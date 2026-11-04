/// <reference types="node" />
/**
 * A scripted Transport, so the store's connect / sync / drop paths can be run
 * in jest with no radio.
 *
 * ⚠️ IT IMPLEMENTS THE REAL INTERFACE, NOT A LOOK-ALIKE. `implements Transport`
 * is what keeps this honest: a method added to src/device/transport.ts fails
 * tsc here until the fake learns it, instead of the store calling something
 * the fake silently lacks and a test passing on `undefined is not a function`
 * caught by one of the store's many best-effort `catch {}` blocks.
 *
 * ⚠️ THE DEFAULTS DESCRIBE CHRIS'S BOARD, NOT AN IDEAL ONE. Firmware 0.25.0,
 * never zeroed. A fake that defaults to a calibrated, fully-populated board
 * makes every test pass on the happy path the real hardware is not on.
 *
 * ⚠️ ONE DEFAULT IS DELIBERATELY NOT CHRIS'S BOARD: readRawState() resolves
 * null, which per the Transport doc means firmware older than 0.9.0. A real
 * 0.25.0 board returns a 124-byte frame. Null is the safe default because a
 * zero-filled frame would decode as zero gains and zero OCV and could write
 * all-zero estimator rows that look like data. A test about a 0.25.0 board's
 * estimator state must set `t.rawState = fakeRawState({...})` explicitly -
 * app-store-link's "Chris's 0.25.0 board still records estimator state" test
 * among them.
 *
 * Three ways to script a method, checked in this order on every call:
 *   1. `hold(m)`  - the next call waits until the test settles the Deferred;
 *                   the tool for interleaving (a drop DURING a sync).
 *   2. `once(m, reply)` - one-shot replies, consumed first-in first-out.
 *   3. `on(m, reply)`   - the standing reply. Defaults are data-backed:
 *                   listCranks/getSamples/getWaveform read `cranks`,
 *                   `samples` and `waveforms` and filter the way the firmware
 *                   does (seq > since; since <= epoch <= until).
 * A reply is a value, an Error (the call rejects with it), or a function of
 * the call's arguments returning either.
 */

import type {
  CrankEvent,
  DeviceConfig,
  DeviceInfo,
  DeviceStatus,
  LogSample,
  RawEstimatorState,
  Telemetry,
  WaveformPoint,
  WifiLink,
  WifiScan,
} from '../src/device/contract';
import { Chemistry, WifiState } from '../src/device/contract';
import { crc16, decodeConfig, decodeRawState, encodeConfig } from '../src/device/codec';
import type { ConnectionState, Transport, TransportKind } from '../src/device/transport';
import { StateEmitter } from '../src/device/transport';

/* ------------------------------------------------------------------ */
/* scripting types                                                     */
/* ------------------------------------------------------------------ */

/** Every Transport method a test can script. */
export type ScriptedMethod =
  | 'connect' | 'readInfo' | 'readConfig' | 'writeConfig' | 'readStatus'
  | 'listCranks' | 'getWaveform' | 'getSamples' | 'sendCommand'
  | 'readRawState' | 'supportsOta' | 'installFirmware' | 'readWifiLink' | 'readWifiScan';

type Args<K extends ScriptedMethod> = Parameters<Transport[K]>;
type Result<K extends ScriptedMethod> = Awaited<ReturnType<Transport[K]>>;

/** A value, an Error to reject with, or a function of the call's arguments. */
export type Reply<K extends ScriptedMethod> =
  | Result<K>
  | Error
  | ((...args: Args<K>) => Result<K> | Promise<Result<K>>);

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(v: T): void;
  reject(e: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/* ------------------------------------------------------------------ */
/* default payloads                                                    */
/* ------------------------------------------------------------------ */

export const FAKE_DEVICE_ID = '441d644f733a';

export function fakeInfo(over: Partial<DeviceInfo> = {}): DeviceInfo {
  return {
    contractVersion: 2,
    deviceId: FAKE_DEVICE_ID,
    firmware: '0.25.0',
    hardware: 'V1',
    sampleRateHz: 3906,
    crankCapacity: 12,
    flashMb: 4,
    ...over,
  };
}

/**
 * A DeviceConfig as the app would DECODE it from a 0.25.0 board.
 *
 * ⚠️ BUILT THROUGH THE REAL CODEC, NOT AS A LITERAL. DeviceConfig is gaining
 * fields (the ADC health bytes 30-37); a literal here would either stop
 * compiling or, cast, hand tests `undefined` where the decoder returns null.
 * Encoding the nameplate and decoding it back yields exactly what an older
 * board produces - provenance bytes zero, so `zeroed` is false - and follows
 * the decoder through any later change for free.
 */
export function fakeConfig(over: Partial<DeviceConfig> = {}): DeviceConfig {
  const nameplate = {
    chemistry: Chemistry.Flooded,
    ratedCca: 0,
    ratedAh: 0,
    reserveCapacityMin: 0,
    installedAt: null,
    shuntMicroOhm: 100,
    vGainPpm: 0,
    vOffsetUv: 0,
  };
  // encodeConfig reads only the nameplate; the cast is the read-only
  // provenance it deliberately never writes.
  const decoded = decodeConfig(encodeConfig(nameplate as unknown as DeviceConfig));
  return { ...decoded, ...over };
}

export function fakeStatus(over: Partial<DeviceStatus> = {}): DeviceStatus {
  return {
    wifi: WifiState.Disabled,
    ssid: null,
    rssi: null,
    ip: null,
    lastErrorCode: 0,
    uptimeMs: 60_000,
    freeHeap: 120_000,
    ...over,
  };
}

/**
 * A RawEstimatorState as decoded from a full-length frame that is all zero
 * except the version byte - a 0.22-0.27 board that has never anchored.
 *
 * ⚠️ ZERO FLOATS DECODE AS 0, NOT null. The firmware writes NaN for "not
 * computed" and this frame does not, so gains and lastOcvVolts arrive as real
 * zeros. Override every field the test depends on; the point of decoding
 * rather than writing a literal is that fields added to the interface later
 * take whatever the decoder gives a zero byte (null / unknown), which is what
 * an older board sends.
 */
export function fakeRawState(over: Partial<RawEstimatorState> = {}): RawEstimatorState {
  // 124 = the full frame since 0.21.0 (park accumulators); decodeRawState
  // picks the layout from the length.
  const b = new Uint8Array(124);
  b[0] = 1;
  new DataView(b.buffer).setUint16(b.length - 2, crc16(b, 0, b.length - 2), true);
  return { ...decodeRawState(b), ...over };
}

export function fakeTelemetry(over: Partial<Telemetry> = {}): Telemetry {
  return {
    uptimeMs: 60_000,
    volts: 12.6,
    amps: -0.05,
    tempC: 21,
    soc: null,
    soh: null,
    netAh: 0,
    crankCount: 0,
    flags: 0,
    receivedAt: Date.now(),
    ...over,
  };
}

/* ------------------------------------------------------------------ */
/* the fake                                                            */
/* ------------------------------------------------------------------ */

export interface FakeTransportInit {
  id?: string;
  kind?: TransportKind;
  info?: Partial<DeviceInfo>;
  cranks?: CrankEvent[];
  samples?: LogSample[];
  waveforms?: Map<number, WaveformPoint[]>;
}

/** One entry of the cross-instance call journal. */
export interface JournalEntry { id: string; method: ScriptedMethod | 'disconnect'; at: 'call' | 'settle' }

export class FakeTransport implements Transport {
  /* ---- counters across every instance -------------------------------- *
   * ⚠️ THESE COUNT `new FakeTransport`, NOT WHAT THE STORE BUILT. With
   * storeHarness's queueTransport() the TEST constructs each fake ahead of
   * time, so `constructed` counts the test's own calls. "How many times did
   * the store build a BleTransport" - the serialised-connect assertion - is
   * `fakes.BleTransport.mock.calls.length` (or `fakes.transports.length`) in
   * storeHarness. Reset these in beforeEach with FakeTransport.reset(). */
  static constructed = 0;
  static instances: FakeTransport[] = [];
  /** Ordered `call`/`settle` events across all instances, for ordering tests. */
  static journal: JournalEntry[] = [];

  static reset(): void {
    FakeTransport.constructed = 0;
    FakeTransport.instances = [];
    FakeTransport.journal = [];
  }

  readonly kind: TransportKind;
  readonly id: string;

  /** Data the default replies serve. Mutate freely between calls. */
  info: DeviceInfo;
  config: DeviceConfig = fakeConfig();
  status: DeviceStatus = fakeStatus();
  rawState: RawEstimatorState | null = null;
  /**
   * null = a 4 MB build with no GATT.WIFI, which is every board in the field
   * today - so that is the default, as readRawState's null is (see the header).
   * A test about a wifi16 board sets these.
   */
  wifiLink: WifiLink | null = null;
  wifiScan: WifiScan | null = null;
  cranks: CrankEvent[];
  samples: LogSample[];
  waveforms: Map<number, WaveformPoint[]>;

  /** Arguments of every call, per method, in order. */
  readonly calls: { [K in ScriptedMethod]: Args<K>[] } = {
    connect: [], readInfo: [], readConfig: [], writeConfig: [], readStatus: [],
    listCranks: [], getWaveform: [], getSamples: [], sendCommand: [],
    readRawState: [], supportsOta: [], installFirmware: [], readWifiLink: [], readWifiScan: [],
  };
  disconnectCalls = 0;
  get sendCommandCalls(): number { return this.calls.sendCommand.length; }

  private emitter = new StateEmitter();
  private telemetryListeners = new Set<(t: Telemetry) => void>();
  // Untyped inside; the public on/once/hold signatures carry the types.
  private standing = new Map<ScriptedMethod, unknown>();
  private oneShot = new Map<ScriptedMethod, unknown[]>();
  private holds = new Map<ScriptedMethod, Deferred<unknown>[]>();

  constructor(init: FakeTransportInit = {}) {
    this.id = init.id ?? 'fake-peripheral';
    this.kind = init.kind ?? 'ble';
    this.info = fakeInfo(init.info);
    this.cranks = init.cranks ?? [];
    this.samples = init.samples ?? [];
    this.waveforms = init.waveforms ?? new Map();
    FakeTransport.constructed++;
    FakeTransport.instances.push(this);
  }

  /* ---- scripting ------------------------------------------------------ */

  /** Replace the standing reply for `m`. */
  on<K extends ScriptedMethod>(m: K, reply: Reply<K>): this {
    this.standing.set(m, reply);
    return this;
  }

  /** Queue a reply used by exactly one call, ahead of the standing one. */
  once<K extends ScriptedMethod>(m: K, reply: Reply<K>): this {
    const q = this.oneShot.get(m) ?? [];
    q.push(reply);
    this.oneShot.set(m, q);
    return this;
  }

  /** The next call to `m` waits on the returned Deferred. */
  hold<K extends ScriptedMethod>(m: K): Deferred<Result<K>> {
    const d = deferred<Result<K>>();
    const q = this.holds.get(m) ?? [];
    q.push(d as Deferred<unknown>);
    this.holds.set(m, q);
    return d;
  }

  /** Drive every onConnectionChange subscriber, exactly as the radio would. */
  emitPhase(s: ConnectionState): void { this.emitter.set(s); }

  /** Deliver one telemetry frame to every subscriber. */
  emitTelemetry(t: Partial<Telemetry> = {}): void {
    const frame = fakeTelemetry(t);
    for (const l of [...this.telemetryListeners]) l(frame);
  }

  get telemetrySubscribers(): number { return this.telemetryListeners.size; }

  /* ---- Transport ------------------------------------------------------ */

  get state(): ConnectionState { return this.emitter.value; }

  onConnectionChange(cb: (s: ConnectionState) => void): () => void {
    // StateEmitter calls back immediately with the current phase, as
    // BleTransport's does - the store's handler has to survive that.
    return this.emitter.subscribe(cb);
  }

  subscribeTelemetry(onSample: (t: Telemetry) => void): () => void {
    this.telemetryListeners.add(onSample);
    return () => { this.telemetryListeners.delete(onSample); };
  }

  subscribeConsoleOutput(): () => void { return () => {}; }

  async connect(): Promise<void> {
    // ⚠️ THE PHASES BleTransport.connectInner EMITS, IN ITS ORDER -
    // connecting, discovering, ready - including the recoverable error phase
    // on a failure BEFORE the rejection: the store's drop handler sees that
    // phase, and a fake that skipped it would hide every bug in how the
    // handler treats a failed connect. The scripted `connect` reply stands
    // for connectToDevice, so a held or failing connect stops in
    // 'connecting'; discovery itself is not scripted and always succeeds.
    this.emitter.set({ phase: 'connecting' });
    try {
      await this.run('connect', [], () => undefined);
    } catch (e: any) {
      this.emitter.set({ phase: 'error', message: e?.message ?? String(e), recoverable: true });
      throw e;
    }
    this.emitter.set({ phase: 'discovering' });
    this.emitter.set({ phase: 'ready' });
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls++;
    FakeTransport.journal.push({ id: this.id, method: 'disconnect', at: 'call' });
    this.telemetryListeners.clear();
    this.emitter.set({ phase: 'disconnected' });
  }

  readInfo(): Promise<DeviceInfo> { return this.run('readInfo', [], () => this.info); }
  readConfig(): Promise<DeviceConfig> { return this.run('readConfig', [], () => this.config); }
  writeConfig(c: DeviceConfig): Promise<void> {
    return this.run('writeConfig', [c], () => { this.config = { ...c }; });
  }
  readStatus(): Promise<DeviceStatus> { return this.run('readStatus', [], () => this.status); }
  readRawState(): Promise<RawEstimatorState | null> {
    return this.run('readRawState', [], () => this.rawState);
  }
  supportsOta(): Promise<boolean> { return this.run('supportsOta', [], () => true); }
  readWifiLink(): Promise<WifiLink | null> { return this.run('readWifiLink', [], () => this.wifiLink); }
  readWifiScan(): Promise<WifiScan | null> { return this.run('readWifiScan', [], () => this.wifiScan); }

  listCranks(...args: Args<'listCranks'>): Promise<CrankEvent[]> {
    return this.run('listCranks', args, (since = 0) => this.cranks.filter((c) => c.seq > since));
  }

  getWaveform(...args: Args<'getWaveform'>): Promise<WaveformPoint[]> {
    return this.run('getWaveform', args, (seq) => {
      const w = this.waveforms.get(seq);
      if (!w) throw new Error(`No waveform stored for crank #${seq}`);
      return w;
    });
  }

  getSamples(...args: Args<'getSamples'>): Promise<LogSample[]> {
    return this.run('getSamples', args, (since = 0, until = 0xffffffff) =>
      this.samples.filter((s) => s.epochS >= since && s.epochS <= until));
  }

  sendCommand(...args: Args<'sendCommand'>): Promise<void> {
    return this.run('sendCommand', args, () => undefined);
  }

  installFirmware(...args: Args<'installFirmware'>): Promise<void> {
    return this.run('installFirmware', args, () => undefined);
  }

  /* ---- the one dispatch path ----------------------------------------- */

  private async run<K extends ScriptedMethod>(
    m: K,
    args: Args<K>,
    fallback: (...a: Args<K>) => Result<K>,
  ): Promise<Result<K>> {
    (this.calls[m] as unknown[]).push(args);
    FakeTransport.journal.push({ id: this.id, method: m, at: 'call' });
    try {
      const held = this.holds.get(m)?.shift();
      if (held) return (await held.promise) as Result<K>;
      const queued = this.oneShot.get(m);
      const reply: unknown = queued?.length ? queued.shift() : this.standing.get(m);
      // ⚠️ AWAIT ONE TICK EVEN FOR A PLAIN VALUE. Every real transport call
      // crosses the bridge, so the store always yields there; a fake that
      // resolved synchronously would hide every race between two awaits.
      await Promise.resolve();
      if (reply === undefined) return fallback(...args);
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'function') return (await reply(...args)) as Result<K>;
      return reply as Result<K>;
    } finally {
      FakeTransport.journal.push({ id: this.id, method: m, at: 'settle' });
    }
  }
}
