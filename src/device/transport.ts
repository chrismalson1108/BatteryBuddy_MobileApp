/**
 * Transport abstraction.
 *
 * BLE, LAN WiFi and the simulator all implement this identical interface, so
 * every screen above it is written once. Swapping a simulated device for a real
 * one is a constructor change, not a rewrite — which is also what keeps the
 * simulator honest, because it has to satisfy the same contract the radio does.
 */

import type {
  CrankEvent,
  DeviceConfig,
  DeviceInfo,
  DeviceStatus,
  LogSample,
  Telemetry,
  WaveformPoint,
  WifiLink,
  WifiScan,
} from './contract';
import type { ConsoleReplyFlags } from './consoleOut';
import type { Command } from './contract';

export type TransportKind = 'ble' | 'wifi' | 'sim';

export type ConnectionState =
  | { phase: 'disconnected' }
  | { phase: 'scanning' }
  | { phase: 'connecting' }
  | { phase: 'discovering' }   // GATT service discovery / MTU negotiation
  | { phase: 'ready' }
  /**
   * `message` is for humans and the link_events breadcrumb; nothing branches
   * on it. `code` is the BLE stack's errorCode when the stack gave one
   * (react-native-ble-plx BleErrorCode), absent for an app-side timeout.
   */
  | { phase: 'error'; message: string; recoverable: boolean; code?: number };

export interface DiscoveredDevice {
  id: string;              // platform handle (BLE peripheral id / IP / 'sim')
  /**
   * ⚠️ NOT THE DEVICE ID, DESPITE THE NAME (appB:APP-ID item 1; the rename to
   * advertisedId is deferred because the connect screen and the store read
   * it). Over BLE this is the 4-hex SUFFIX of the advert name 'BBUD-XXXX'
   * (firmware Ble.cpp: snprintf "BBUD-%02X%02X", mac[4], mac[5]) - two bytes
   * of the MAC, never the 12-hex id. For the simulator it is the sim's 12-hex
   * id. Use it for display and for seeding the simulator only; the device id
   * is DeviceInfo.deviceId, read after connecting. src/domain/transport.ts
   * has isDeviceId / isAdvertSuffixShaped to keep the two apart.
   */
  deviceId: string | null;
  name: string;
  rssi: number | null;
  kind: TransportKind;
}

/** The time axis of a stored waveform, as the crank record reports it. */
export interface WaveformAxis {
  bucketMs: number | null;
  prePoints: number;
  durationMs: number;
}

import type { SendOptions } from '../domain/otaTransfer';
import type { RawEstimatorState } from './contract';

export interface TransportProgress {
  /** 0..1 for long bulk pulls, so the UI can show something truthful. */
  fraction: number;
  label: string;
}

export interface Transport {
  readonly kind: TransportKind;
  /** Platform handle this transport was opened against. */
  readonly id: string;

  connect(): Promise<void>;
  disconnect(): Promise<void>;

  readInfo(): Promise<DeviceInfo>;
  readConfig(): Promise<DeviceConfig>;
  writeConfig(config: DeviceConfig): Promise<void>;
  readStatus(): Promise<DeviceStatus>;

  /** Returns an unsubscribe function. */
  subscribeTelemetry(onSample: (t: Telemetry) => void): () => void;
  /**
   * Whole replies to Command.ConsoleLine (firmware 0.36.0, GATT.CONSOLE_OUT),
   * reassembled from their frames and delivered on the LAST one. Returns an
   * unsubscribe function. A board without CONSOLE_OUT simply never calls back.
   */
  subscribeConsoleOutput(onReply: (text: string, flags: ConsoleReplyFlags) => void): () => void;
  onConnectionChange(cb: (s: ConnectionState) => void): () => void;
  get state(): ConnectionState;

  listCranks(sinceSeq?: number, onProgress?: (p: TransportProgress) => void): Promise<CrankEvent[]>;
  /**
   * `axis` comes from the crank record the caller already holds. Without it the
   * transport can only count points, so it has to guess the time axis — and the
   * guess (spread evenly across durationMs) is wrong once the device records a
   * pre-trigger region and adapts its bucket width.
   */
  getWaveform(seq: number, axis?: WaveformAxis, onProgress?: (p: TransportProgress) => void): Promise<WaveformPoint[]>;
  getSamples(sinceEpoch?: number, untilEpoch?: number, onProgress?: (p: TransportProgress) => void): Promise<LogSample[]>;

  sendCommand(cmd: Command, arg?: Uint8Array): Promise<void>;

  /**
   * Is this board capable of an over-the-air update?
   *
   * Answered by discovering the OTA characteristic, not by reading a version:
   * the version is the thing an update changes, and gating on it means a board
   * with a mis-set one is either refused an update it could take or offered
   * one it cannot.
   */
  supportsOta(): Promise<boolean>;

  /**
   * The RAW accumulators behind the device's estimates, or null on firmware
   * that predates them (before 0.9.0).
   *
   * ⚠️ NULL IS NOT AN ERROR AND MUST NOT FAIL THE SYNC AROUND IT. An older
   * board is not broken; it simply has nothing to say here, and refusing to
   * download its cranks over that would be a regression for every unit not yet
   * updated.
   */
  readRawState(): Promise<RawEstimatorState | null>;

  /**
   * The WiFi uplink's state (GATT.WIFI), or null when the board does not
   * publish it - every 4 MB build, which has no radio code at all.
   *
   * ⚠️ null IS ANSWERED BY DISCOVERY, LIKE readRawState AND supportsOta. A
   * decode failure (a newer layout, a CRC mismatch) or a read timeout
   * PROPAGATES: "this board has no WiFi" and "this app cannot read this
   * board's WiFi" are different sentences, and the second one is fixed by
   * updating the app.
   */
  readWifiLink(): Promise<WifiLink | null>;

  /** The networks the board heard on its last scan (GATT.WIFI_SCAN); null exactly when readWifiLink is. */
  readWifiScan(): Promise<WifiScan | null>;

  /**
   * Send a firmware image and resolve once the DEVICE reports it verified.
   *
   * ⚠️ RESOLVING DOES NOT MEAN THE NEW IMAGE IS RUNNING — it means the device
   * accepted and verified it and is rebooting. Confirm by reconnecting and
   * reading the version back. The device reverts an image that does not boot,
   * so a reconnect showing the OLD version is a successful rollback, not a
   * failed install.
   */
  installFirmware(image: Uint8Array, publishedCrc32: number | null, opts?: SendOptions): Promise<void>;
}

export interface Scanner {
  readonly kind: TransportKind;
  start(onFound: (d: DiscoveredDevice) => void): Promise<void>;
  stop(): void;
}

/** Small helper for the connection-state fan-out every transport needs. */
export class StateEmitter {
  private listeners = new Set<(s: ConnectionState) => void>();
  private current: ConnectionState = { phase: 'disconnected' };

  get value() { return this.current; }

  set(s: ConnectionState) {
    this.current = s;
    for (const l of this.listeners) l(s);
  }

  subscribe(cb: (s: ConnectionState) => void): () => void {
    this.listeners.add(cb);
    cb(this.current);
    return () => { this.listeners.delete(cb); };
  }
}
