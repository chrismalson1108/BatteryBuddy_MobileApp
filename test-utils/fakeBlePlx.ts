/// <reference types="node" />
/**
 * react-native-ble-plx 3.5.1 over a fake iOS CoreBluetooth, modelled on what
 * the native code actually does - so the transport, the standing connection
 * request and the store can be driven through a terminated app, a relaunch
 * and a night parked beside the phone, in jest (E43).
 *
 * ⚠️ IT OUTLIVES THE JS PROCESS, AS iOS DOES. createFakeIos() is made by the
 * test, outside jest's module registry; each loadStore() is a new process that
 * gets a new ble-plx module bound to the same phone. terminate() ends a
 * process the way iOS does: with a restore identifier on the central (and no
 * force-quit) the app's pending requests and links are PRESERVED, and a
 * request that completes while no process runs sets `relaunchDue` - the test
 * then launches the app in the background. Without one, they are dropped.
 *
 * What it models, each from the source or Apple's guidance:
 *   - connectToDevice with no timeout stays pending until the board is in
 *     range and its single central slot is free (Ble.cpp re-advertises only
 *     on disconnect); `{timeout}` rejects "Operation timed out" and cancels.
 *   - ⚠️ A SECOND connectToDevice FOR THE SAME PERIPHERAL CANCELS BOTH, as
 *     MultiplatformBleAdapter 0.2.0 does: the new request is issued first, then
 *     the old one is disposed - it rejects ("Operation was cancelled") and its
 *     disposal calls cancelPeripheralConnection on the shared CBPeripheral, so
 *     the NEW request never completes (until its timeout, if it has one).
 *   - connectToDevice is refused unless the radio is PoweredOn (RxBluetoothKit
 *     BluetoothError(state:) covers unknown, resetting, off, unauthorized).
 *     A request that times out or fails takes the adapter's onError path:
 *     onPeripheralDisconnected drops it from connectedPeripherals ("known")
 *     and fires a disconnection event with no error.
 *   - cancelDeviceConnection on a peripheral in connectedPeripherals takes the
 *     CONNECTED branch (BleModule.swift:466-482) - a restored PENDING
 *     peripheral included (:178-179): it cancels natively, resolves only on
 *     didDisconnect (never, for a pending one, unless
 *     `didDisconnectOnPendingCancel`), and does NOT dispose the JS request,
 *     which is left orphaned in connectingPeripherals - so the next connect
 *     for that peripheral is cancelled when the orphan is replaced. Otherwise
 *     it disposes the pending request (which rejects) and rejects itself
 *     ("cancelled"). `cancelGate` holds it to model a cancel that has not
 *     landed.
 *   - setState: listeners hear every change; leaving PoweredOn rejects every
 *     pending request and drops every link (didDisconnect with an error).
 *   - isDeviceConnected is true only for a link the adapter knows in THIS
 *     process (its connectedPeripherals): one it connected, or one restored.
 *   - restoration: a manager created with restoreStateIdentifier gets
 *     restoreStateFunction({ connectedPeripherals }) - connected AND pending
 *     peripherals, as CBCentralManagerRestoredStatePeripheralsKey holds - or
 *     null on a launch with nothing preserved.
 *   - the board: GATT reads (DEVICE_INFO, CONFIG, STATUS), COMMAND and CONFIG
 *     writes, an empty bulk transfer per request, and a TELEMETRY notify every
 *     500 ms while subscribed - removing the monitor writes the CCCD off and
 *     the notifies stop (arduino-esp32 BLECharacteristic::notify checks it).
 *     `dead` is a board iOS still thinks is connected that answers nothing;
 *     `mute` answers discovery and reads but sends no telemetry frame.
 *   - restoration lists the peripherals in `restoreOrder` (CoreBluetooth's own
 *     order is undocumented).
 */

import { BulkFrameType, BulkOp, GATT, type DeviceInfo, type Telemetry } from '../src/device/contract';
import { encodeBulkFrame, encodeConfig, encodeDeviceInfo, encodeStatus, encodeTelemetry } from '../src/device/codec';
import { fakeConfig, fakeInfo, fakeStatus, fakeTelemetry } from './fakeTransport';

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const lc = (u: string) => String(u).toLowerCase();
const TELEMETRY_MS = 500;

export interface FakeBoardInit {
  peripheralId: string;
  deviceId: string;
  info?: Partial<DeviceInfo>;
  inRange?: boolean;
}

export interface Counters {
  /** connectToDevice calls, per peripheral. */
  nativeConnects: Map<string, number>;
  cancels: Map<string, number>;
  /** Links that came up, per peripheral. */
  linkUps: Map<string, number>;
  /** TELEMETRY notifications delivered to the app. */
  notifications: number;
  /** ...of which while the app was in the background. */
  notificationsInBackground: number;
  /** Times iOS woke the app for a Bluetooth event while it was in the background (connect, notify, disconnect). */
  backgroundWakes: number;
  relaunches: number;
}

type Listener = (err: unknown, dev: unknown) => void;

interface Req { pid: string; resolve: (d: unknown) => void; reject: (e: unknown) => void; settled: boolean; timer: ReturnType<typeof setTimeout> | null }

interface Proc {
  mgr: any;
  reqs: Map<string, Req>;
  /** The adapter's connectedPeripherals: what isDeviceConnected / cancel can see. */
  known: Set<string>;
  disconnectListeners: Map<string, Set<Listener>>;
  monitors: Map<string, Map<string, (err: unknown, ch: { value: string } | null) => void>>;
  appState: () => string;
}

export class FakeBoard {
  readonly peripheralId: string;
  readonly deviceId: string;
  info: DeviceInfo;
  flags = 0;
  volts = 12.62;
  amps = -0.04;
  crankCount = 0;
  inRange: boolean;
  /** Another phone holds the board's one central slot. */
  otherCentral = false;
  /** iOS still believes in the link, but the board answers nothing (a board mid-reset). */
  dead = false;
  /** Answers discovery and reads, but never sends a telemetry frame. */
  mute = false;
  /** Who is connected: this phone, another, or nobody (advertising). */
  connected: 'us' | 'other' | null = null;
  telemetrySubscribed = false;
  commands: number[] = [];
  /** The name in its advertisement ('BBUD-' + the last two MAC bytes, as Ble.cpp formatName); null = not heard. */
  advertisedName: string | null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private xfer = 100;

  constructor(private ios: FakeIos, init: FakeBoardInit) {
    this.peripheralId = init.peripheralId;
    this.deviceId = init.deviceId;
    this.info = fakeInfo({ deviceId: init.deviceId, firmware: '0.46.0', ...init.info });
    this.inRange = init.inRange ?? false;
    this.advertisedName = `BBUD-${init.deviceId.slice(-4).toUpperCase()}`;
  }

  /** Advertising: in range and nobody connected. */
  get advertising(): boolean { return this.inRange && this.connected == null && !this.otherCentral; }

  /** The board comes in range (or leaves it: a live link drops, as a supervision timeout would). */
  setInRange(v: boolean): void {
    this.inRange = v;
    if (!v && this.connected === 'us') this.ios.dropLink(this.peripheralId);
    if (v) { this.ios.tryComplete(this.peripheralId); this.ios.reportAdvert(this); }
  }

  /** Another phone connects (true) or lets go (false); the board re-advertises when it lets go. */
  setOtherCentral(v: boolean): void {
    this.otherCentral = v;
    if (v && this.connected == null) this.connected = 'other';
    if (!v && this.connected === 'other') { this.connected = null; this.ios.tryComplete(this.peripheralId); this.ios.reportAdvert(this); }
  }

  setFlags(flags: number): void { this.flags = flags; }

  telemetry(): Telemetry {
    return fakeTelemetry({ flags: this.flags, volts: this.volts, amps: this.amps, crankCount: this.crankCount, uptimeMs: 3_600_000 });
  }

  /** @internal */ startTicking(): void {
    if (this.tick || !this.telemetrySubscribed || this.connected !== 'us') return;
    this.tick = setInterval(() => {
      if (this.connected !== 'us' || !this.telemetrySubscribed || this.dead || this.mute) return;
      this.ios.notify(this.peripheralId, GATT.TELEMETRY, b64(encodeTelemetry(this.telemetry())));
    }, TELEMETRY_MS);
    (this.tick as unknown as { unref?: () => void }).unref?.();
  }

  /** @internal */ stopTicking(): void {
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
  }

  /** @internal */ chars(): string[] {
    return [GATT.DEVICE_INFO, GATT.TELEMETRY, GATT.CONFIG, GATT.COMMAND, GATT.BULK_CTRL, GATT.BULK_DATA, GATT.STATUS];
  }

  /** @internal */ read(uuid: string): string | null {
    switch (lc(uuid)) {
      case lc(GATT.DEVICE_INFO): return b64(encodeDeviceInfo(this.info));
      case lc(GATT.CONFIG): return b64(encodeConfig(fakeConfig()));
      case lc(GATT.STATUS): return b64(encodeStatus(fakeStatus({ uptimeMs: 3_600_000 })));
      default: return null;
    }
  }

  /** @internal */ write(uuid: string, value: string): void {
    const bytes = Buffer.from(value, 'base64');
    if (lc(uuid) === lc(GATT.COMMAND)) { this.commands.push(bytes[0]); return; }
    if (lc(uuid) !== lc(GATT.BULK_CTRL)) return;
    const op = bytes[0];
    if (op === BulkOp.Abort) return;
    // Every request answered with an empty transfer: a Header announcing 0 chunks, then the End.
    const x = ++this.xfer;
    const frame = (type: number) => b64(encodeBulkFrame({ type, xferId: x, chunkIndex: 0, totalChunks: 0, payload: new Uint8Array(0) }));
    Promise.resolve().then(() => {
      this.ios.notify(this.peripheralId, GATT.BULK_DATA, frame(BulkFrameType.Header));
      this.ios.notify(this.peripheralId, GATT.BULK_DATA, frame(BulkFrameType.End));
    });
  }
}

export class FakeIos {
  readonly boards = new Map<string, FakeBoard>();
  /** CoreBluetooth's view, for this app: requests waiting for a board, and links. */
  readonly pending = new Set<string>();
  readonly links = new Set<string>();
  /** The restore identifier of the current (or last) process's central, if it had one. */
  restoreId: string | null = null;
  /** State preserved for a terminated process (restore identifier, not force-quit). */
  preservedFor: string | null = null;
  /** A preserved request completed with no process running: iOS will relaunch the app. */
  relaunchDue = false;
  state = 'PoweredOn';
  cancelGate: Promise<void> | null = null;
  /** Does CoreBluetooth call didDisconnect when a PENDING connection is cancelled? Unknown; default no. */
  didDisconnectOnPendingCancel = false;
  /** The order restoreStateFunction lists the restored peripherals in. */
  restoreOrder: 'connected-first' | 'pending-first' = 'connected-first';
  private stateListeners = new Set<(s: string) => void>();
  counters: Counters = {
    nativeConnects: new Map(), cancels: new Map(), linkUps: new Map(),
    notifications: 0, notificationsInBackground: 0, backgroundWakes: 0, relaunches: 0,
  };
  /** Every connectToDevice, in order: [peripheral, timeout or null]. */
  readonly connectCalls: [string, number | null][] = [];
  /** Every native call and event, in order - for a test that has to show the sequence. */
  readonly log: string[] = [];
  /** The app's scan (one per manager, as ble-plx): its listener, and what it has reported this session. */
  private scan: { cb: (e: unknown, d: unknown) => void; seen: Set<string> } | null = null;
  get scanning(): boolean { return this.scan != null; }
  /**
   * CoreBluetooth's own view: the central is scanning for this app. It outlives a
   * terminated process with a restore identifier (iOS preserves the scan), and
   * only a scan subscription's disposal stops it (centralManager.stopScan): the
   * adapter's stopDeviceScan with no subscription of this process does nothing.
   */
  cbScanning = false;
  private scanStartedHere = false;
  proc: Proc | null = null;

  addBoard(init: FakeBoardInit): FakeBoard {
    const b = new FakeBoard(this, init);
    this.boards.set(init.peripheralId, b);
    return b;
  }

  private bump(m: Map<string, number>, k: string) { m.set(k, (m.get(k) ?? 0) + 1); }

  private wake(): void {
    if (this.proc && this.proc.appState() === 'background') this.counters.backgroundWakes++;
  }

  /** The ble-plx module for a new JS process. `appState` reads that process's AppState. */
  module(appState: () => string = () => 'active'): any {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const ios = this;
    const never = () => new Promise<never>(() => { /* a process iOS has ended: nothing answers */ });
    class BleManager {
      static sharedInstance: BleManager | null = null;
      constructor(opts: any = {}) {
        if (BleManager.sharedInstance) return BleManager.sharedInstance;
        BleManager.sharedInstance = this;
        ios.attach(this, opts, appState);
      }
      /** Is this manager's process the one iOS is running? A dead process's calls go nowhere. */
      private alive() { return ios.proc?.mgr === this; }
      async state() { return ios.state; }
      onStateChange(cb: (s: string) => void, emit = false) {
        if (!this.alive()) return { remove() {} };
        ios.stateListeners.add(cb);
        if (emit) cb(ios.state);
        return { remove: () => { ios.stateListeners.delete(cb); } };
      }
      connectToDevice(id: string, opts?: { timeout?: number } | null) { return this.alive() ? ios.connect(id, opts ?? null) : never(); }
      cancelDeviceConnection(id: string) { return this.alive() ? ios.cancel(id) : never(); }
      async isDeviceConnected(id: string) { return this.alive() && !!ios.proc?.known.has(id) && ios.links.has(id); }
      async devices(ids: string[]) { return this.alive() ? ids.filter((i) => ios.boards.has(i)).map((i) => ios.device(i)) : []; }
      async connectedDevices() { return this.alive() ? [...ios.links].map((i) => ios.device(i)) : []; }
      onDeviceDisconnected(id: string, cb: Listener) { return this.alive() ? ios.listen(id, cb) : { remove() {} }; }
      startDeviceScan(_u: string[] | null, _o: unknown, cb: (e: unknown, d: unknown) => void) { if (this.alive()) ios.startScan(cb); }
      stopDeviceScan() { if (this.alive()) ios.stopScan(); }
      async destroy() { BleManager.sharedInstance = null; }
    }
    return { BleManager, __ios: ios };
  }

  /** @internal */ attach(mgr: any, opts: any, appState: () => string): void {
    const proc: Proc = { mgr, reqs: new Map(), known: new Set(), disconnectListeners: new Map(), monitors: new Map(), appState };
    this.proc = proc;
    const id: string | null = opts?.restoreStateIdentifier ?? null;
    const preserved = this.preservedFor != null && this.preservedFor === id;
    if (this.preservedFor != null && !preserved) { this.pending.clear(); this.links.clear(); }
    this.preservedFor = null;
    this.restoreId = id;
    const fn = opts?.restoreStateFunction;
    if (id && typeof fn === 'function') {
      const restored = !preserved ? null : this.restoreOrder === 'connected-first'
        ? [...new Set([...this.links, ...this.pending])]
        : [...new Set([...this.pending, ...this.links])];
      // The native event arrives after createClient, never inside the constructor.
      Promise.resolve().then(() => {
        if (this.proc !== proc) return;
        if (!restored) { fn(null); return; }
        for (const pid of restored) proc.known.add(pid);
        fn({ connectedPeripherals: restored.map((pid) => this.device(pid)) });
      });
    }
  }

  /**
   * iOS ends the app. With a restore identifier and no force-quit its requests
   * and links are preserved; otherwise they go (and a board linked to it
   * re-advertises).
   */
  terminate(opts: { forceQuit?: boolean } = {}): void {
    const proc = this.proc;
    this.proc = null;
    this.scan = null;
    this.scanStartedHere = false;
    if (!this.restoreId || opts.forceQuit) this.cbScanning = false;   // preserved only with a restore identifier
    this.stateListeners.clear();
    if (proc) for (const r of proc.reqs.values()) if (r.timer) clearTimeout(r.timer);
    for (const b of this.boards.values()) b.stopTicking();
    if (this.restoreId && !opts.forceQuit) {
      this.preservedFor = this.restoreId;
      // Notifications stop with the process; the subscription state is kept by iOS but nothing reads it here.
      for (const b of this.boards.values()) b.telemetrySubscribed = false;
      return;
    }
    for (const pid of this.links) { const b = this.boards.get(pid); if (b && b.connected === 'us') b.connected = null; }
    this.pending.clear();
    this.links.clear();
    for (const b of this.boards.values()) { b.telemetrySubscribed = false; if (b.inRange) this.tryComplete(b.peripheralId); }
  }

  /** The test launched the relaunch iOS asked for. */
  relaunched(): void { this.relaunchDue = false; this.counters.relaunches++; }

  /** @internal */ connect(pid: string, opts: { timeout?: number } | null): Promise<unknown> {
    const proc = this.proc;
    if (!proc) return new Promise(() => { /* a manager from a process iOS has ended: nothing answers */ });
    this.bump(this.counters.nativeConnects, pid);
    this.connectCalls.push([pid, opts?.timeout ?? null]);
    this.log.push(`connect ${pid}${opts?.timeout ? ` timeout=${opts.timeout}` : ''}`);
    if (this.state !== 'PoweredOn') {
      // RxBluetoothKit refuses at once outside PoweredOn - BEFORE the peripheral lookup, so the adapter's onError
      // has no peripheral: it dispatches a disconnection event for the id and leaves connectedPeripherals alone.
      this.fireDisconnect(proc, pid);
      return Promise.reject(Object.assign(new Error(`BluetoothLE is in ${this.state} state`), { errorCode: 102 }));
    }
    return new Promise((resolve, reject) => {
      const req: Req = { pid, resolve, reject, settled: false, timer: null };
      const settle = (fn: () => void) => { if (req.settled) return; req.settled = true; if (req.timer) clearTimeout(req.timer); fn(); };
      // Subscribed first: CBCentralManager.connect, or at once if already connected.
      const already = this.links.has(pid);
      if (!already) this.pending.add(pid);
      // Then the old request is replaced: disposed (rejects), and its disposal cancels the CBPeripheral's pending
      // connection - the one just issued.
      const old = proc.reqs.get(pid);
      proc.reqs.set(pid, req);
      if (old && !old.settled) {
        old.settled = true;
        if (old.timer) clearTimeout(old.timer);
        old.reject(Object.assign(new Error('Operation was cancelled'), { errorCode: 2 }));
        if (!this.links.has(pid)) this.pending.delete(pid);
      }
      if (already) {
        proc.known.add(pid);
        proc.reqs.delete(pid);
        settle(() => resolve(this.device(pid)));
        return;
      }
      if (opts?.timeout) {
        req.timer = setTimeout(() => {
          // onError (onPeripheralDisconnected), then the disposal cancels the CoreBluetooth request.
          if (proc.reqs.get(pid) === req) proc.reqs.delete(pid);
          if (!this.links.has(pid)) this.pending.delete(pid);
          this.onConnectError(proc, pid);
          settle(() => reject(Object.assign(new Error('Operation timed out'), { errorCode: 3 })));
        }, opts.timeout);
      }
      (req as any).settle = settle;
      this.tryComplete(pid);
    });
  }

  /** @internal */ tryComplete(pid: string): void {
    const b = this.boards.get(pid);
    if (this.state !== 'PoweredOn') return;
    if (!b || !this.pending.has(pid) || !b.inRange || b.connected != null || b.otherCentral) return;
    this.pending.delete(pid);
    this.links.add(pid);
    b.connected = 'us';
    this.bump(this.counters.linkUps, pid);
    this.log.push(`linked ${pid}`);
    const proc = this.proc;
    if (!proc) {
      if (this.preservedFor) this.relaunchDue = true;
      return;
    }
    proc.known.add(pid);
    this.wake();
    const req = proc.reqs.get(pid);
    if (req && !req.settled) {
      proc.reqs.delete(pid);
      (req as any).settle(() => req.resolve(this.device(pid)));
    }
  }

  /** The adapter's connect onError: onPeripheralDisconnected - out of connectedPeripherals, a disconnection event. */
  private onConnectError(proc: Proc, pid: string): void {
    proc.known.delete(pid);
    this.fireDisconnect(proc, pid);
  }

  private fireDisconnect(proc: Proc, pid: string): void {
    for (const l of [...(proc.disconnectListeners.get(pid) ?? [])]) {
      try { l(null, this.device(pid)); } catch { /* a listener's own failure */ }
    }
  }

  /** @internal */ cancel(pid: string): Promise<unknown> {
    const proc = this.proc;
    if (!proc) return Promise.reject(new Error('Operation was cancelled'));
    this.bump(this.counters.cancels, pid);
    this.log.push(`cancel ${pid}`);
    if (proc.known.has(pid)) {
      // The CONNECTED branch: cancelPeripheralConnection, resolved on didDisconnect. The JS request (if any) is
      // NOT disposed: it stays in connectingPeripherals, orphaned.
      if (!this.links.has(pid)) {
        this.pending.delete(pid);
        if (!this.didDisconnectOnPendingCancel) return new Promise(() => { /* no didDisconnect for a pending one */ });
        proc.known.delete(pid);
        return Promise.resolve(this.device(pid));
      }
      const land = () => {
        proc.known.delete(pid);
        if (this.links.has(pid)) this.unlink(pid, null);
        this.pending.delete(pid);
        return this.device(pid);
      };
      return this.cancelGate ? this.cancelGate.then(land) : Promise.resolve().then(land);
    }
    const req = proc.reqs.get(pid);
    if (req && !req.settled) {
      proc.reqs.delete(pid);
      (req as any).settle(() => req.reject(Object.assign(new Error('Operation was cancelled'), { errorCode: 2 })));
    }
    if (!this.links.has(pid)) this.pending.delete(pid);
    return Promise.reject(Object.assign(new Error('Operation was cancelled'), { errorCode: 2 }));
  }

  /** @internal */ startScan(cb: (e: unknown, d: unknown) => void): void {
    this.scan = { cb, seen: new Set() };
    this.cbScanning = this.state === 'PoweredOn';
    this.scanStartedHere = true;
    this.log.push('scan');
    for (const b of this.boards.values()) this.reportAdvert(b);
  }

  /** @internal */ stopScan(): void {
    if (this.scan) this.log.push('scan stopped');
    this.scan = null;
    // Only this process's own subscription's disposal reaches centralManager.stopScan.
    if (this.scanStartedHere && this.state === 'PoweredOn') this.cbScanning = false;
    this.scanStartedHere = false;
  }

  /** @internal */ reportAdvert(b: FakeBoard): void {
    const sc = this.scan;
    if (!sc || !this.proc || !b.advertising || sc.seen.has(b.peripheralId)) return;
    sc.seen.add(b.peripheralId);         // allowDuplicates: false
    this.wake();
    sc.cb(null, { id: b.peripheralId, name: b.advertisedName, localName: b.advertisedName, serviceUUIDs: [GATT.SERVICE] });
  }

  /**
   * Bluetooth changes state (the user's switch, a reset). Listeners hear it;
   * leaving PoweredOn rejects every pending request (RxBluetoothKit's ensure)
   * and drops every link.
   */
  setState(s: string): void {
    this.state = s;
    this.log.push(`state ${s}`);
    const proc = this.proc;
    if (s !== 'PoweredOn') {
      if (proc) {
        for (const [pid, req] of [...proc.reqs]) {
          if (req.settled) continue;
          proc.reqs.delete(pid);
          this.onConnectError(proc, pid);
          (req as any).settle(() => req.reject(Object.assign(new Error('BluetoothLE is powered off'), { errorCode: 102 })));
        }
      }
      this.pending.clear();
      for (const pid of [...this.links]) { this.proc?.known.delete(pid); this.unlink(pid, { errorCode: 201, message: 'Bluetooth turned off' }); }
    }
    for (const l of [...this.stateListeners]) { try { l(s); } catch { /* a listener's own failure */ } }
  }

  /** The link is gone with no event reaching the app (a restored link whose disconnection nobody monitors yet). */
  dropLinkSilently(pid: string): void {
    this.links.delete(pid);
    const b = this.boards.get(pid);
    if (b) { if (b.connected === 'us') b.connected = null; b.telemetrySubscribed = false; b.stopTicking(); }
  }

  /** The link drops on its own (out of range, a reset): a disconnection event with no error, as the adapter sends. */
  dropLink(pid: string): void {
    if (!this.links.has(pid)) return;
    this.proc?.known.delete(pid);
    this.unlink(pid, null);
  }

  private unlink(pid: string, err: unknown): void {
    this.links.delete(pid);
    this.log.push(`unlinked ${pid}`);
    const b = this.boards.get(pid);
    if (b) {
      if (b.connected === 'us') b.connected = b.otherCentral ? 'other' : null;
      b.telemetrySubscribed = false;
      b.dead = false;                     // the board that stopped answering has rebooted and advertises again
      b.stopTicking();
    }
    const proc = this.proc;
    if (proc) {
      this.wake();
      proc.monitors.delete(pid);
      for (const l of [...(proc.disconnectListeners.get(pid) ?? [])]) {
        try { l(err, this.device(pid)); } catch { /* a listener's own failure */ }
      }
    }
    // The board re-advertises: another request (another phone's, in a real car) can have it.
    if (b && b.inRange && this.state === 'PoweredOn') { this.tryComplete(pid); if (b.advertising) this.reportAdvert(b); }
  }

  /** @internal */ listen(pid: string, cb: Listener) {
    const proc = this.proc;
    if (!proc) return { remove: () => {} };
    const set = proc.disconnectListeners.get(pid) ?? new Set<Listener>();
    proc.disconnectListeners.set(pid, set);
    set.add(cb);
    return { remove: () => { set.delete(cb); } };
  }

  /** @internal */ notify(pid: string, uuid: string, value: string): void {
    const proc = this.proc;
    const cb = proc?.monitors.get(pid)?.get(lc(uuid));
    if (!proc || !cb || !this.links.has(pid)) return;
    if (lc(uuid) === lc(GATT.TELEMETRY)) {
      this.counters.notifications++;
      if (proc.appState() === 'background') this.counters.notificationsInBackground++;
    }
    this.wake();
    cb(null, { value });
  }

  private linked(pid: string, owner: Proc | null = this.proc): boolean {
    return owner != null && this.proc === owner && owner.known.has(pid) && this.links.has(pid);
  }

  /** A ble-plx Device for the peripheral, bound to the current process. */
  device(pid: string): any {
    const ios = this;
    const owner = this.proc;
    const b = () => ios.boards.get(pid)!;
    const notConnected = () => Object.assign(new Error(`Device ${pid} is not connected`), { errorCode: 205 });
    return {
      id: pid,
      name: `BBUD-${pid.slice(-4)}`,
      localName: null,
      async requestMTU() { return this; },
      discoverAllServicesAndCharacteristics() {
        if (!ios.linked(pid, owner)) return Promise.reject(notConnected());
        if (b().dead) return new Promise(() => { /* a dead board answers nothing */ });
        return Promise.resolve(this);
      },
      onDisconnected(cb: Listener) { return ios.proc === owner ? ios.listen(pid, cb) : { remove() {} }; },
      monitorCharacteristicForService(_s: string, uuid: string, cb: (e: unknown, ch: { value: string } | null) => void) {
        const proc = ios.proc;
        if (!proc || proc !== owner) return { remove() {} };
        const m = proc.monitors.get(pid) ?? new Map();
        proc.monitors.set(pid, m);
        m.set(lc(uuid), cb);
        if (lc(uuid) === lc(GATT.TELEMETRY) && ios.linked(pid, owner)) { b().telemetrySubscribed = true; b().startTicking(); }
        return {
          remove: () => {
            if (m.get(lc(uuid)) === cb) m.delete(lc(uuid));
            // ble-plx disposes the monitor with setNotifyValue(false): the CCCD goes off and the board stops.
            if (lc(uuid) === lc(GATT.TELEMETRY)) { b().telemetrySubscribed = false; b().stopTicking(); }
          },
        };
      },
      async characteristicsForService() {
        if (!ios.linked(pid, owner)) throw notConnected();
        return b().chars().map((uuid) => ({ uuid }));
      },
      readCharacteristicForService(_s: string, uuid: string) {
        if (!ios.linked(pid, owner)) return Promise.reject(notConnected());
        if (b().dead) return new Promise(() => { /* nothing answers */ });
        const v = b().read(uuid);
        return v == null ? Promise.reject(new Error(`no characteristic ${uuid}`)) : Promise.resolve({ value: v });
      },
      async writeCharacteristicWithResponseForService(_s: string, uuid: string, value: string) {
        if (!ios.linked(pid, owner)) throw notConnected();
        b().write(uuid, value);
        return {};
      },
      async writeCharacteristicWithoutResponseForService(_s: string, uuid: string, value: string) {
        if (!ios.linked(pid, owner)) throw notConnected();
        b().write(uuid, value);
        return {};
      },
      cancelConnection() { return ios.proc === owner ? ios.cancel(pid) : Promise.reject(new Error('Operation was cancelled')); },
    };
  }
}

export function createFakeIos(): FakeIos { return new FakeIos(); }
