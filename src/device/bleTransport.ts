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
  BulkFrameType,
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
} from './contract';
import {
  base64ToBytes,
  bytesToBase64,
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

/** One BleManager for the whole app — constructing more than one is a common
 *  cause of phantom "device not found" errors. */
let sharedManager: BleManager | null = null;
export function bleManager(): BleManager {
  if (!sharedManager) sharedManager = new BleManager();
  return sharedManager;
}

const BULK_TIMEOUT_MS = 15_000;
/** ACK every N chunks — flow control without a round trip per chunk. */
const ACK_INTERVAL = 8;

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
  private bulkSub: Subscription | null = null;
  private disconnectSub: Subscription | null = null;
  private bulkBusy = false;

  constructor(peripheralId: string) {
    this.id = peripheralId;
  }

  get state(): ConnectionState { return this.emitter.value; }
  onConnectionChange(cb: (s: ConnectionState) => void) { return this.emitter.subscribe(cb); }

  async connect(): Promise<void> {
    const mgr = bleManager();
    try {
      this.emitter.set({ phase: 'connecting' });
      let dev = await mgr.connectToDevice(this.id, { timeout: 12_000 });

      this.emitter.set({ phase: 'discovering' });
      // The telemetry frame is 28 bytes, which does not fit the 23-byte default
      // MTU. iOS negotiates on its own; Android must be asked explicitly.
      if (Platform.OS === 'android') {
        try { dev = await dev.requestMTU(PREFERRED_MTU); } catch { /* falls back to negotiated */ }
      }
      dev = await dev.discoverAllServicesAndCharacteristics();
      this.device = dev;

      this.disconnectSub = dev.onDisconnected((err) => {
        this.teardownSubscriptions();
        this.emitter.set(
          err
            ? { phase: 'error', message: err.message ?? 'Device disconnected', recoverable: true }
            : { phase: 'disconnected' }
        );
      });

      await this.startTelemetry();
      this.emitter.set({ phase: 'ready' });
    } catch (e: any) {
      this.emitter.set({ phase: 'error', message: e?.message ?? String(e), recoverable: true });
      throw e;
    }
  }

  async disconnect(): Promise<void> {
    this.teardownSubscriptions();
    try { await this.device?.cancelConnection(); } catch { /* already gone */ }
    this.device = null;
    this.emitter.set({ phase: 'disconnected' });
  }

  private teardownSubscriptions() {
    this.telemetrySub?.remove(); this.telemetrySub = null;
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
        try {
          const t = decodeTelemetry(base64ToBytes(ch.value));
          for (const l of this.telemetryListeners) l(t);
        } catch {
          // A malformed frame is not worth tearing the connection down for;
          // a persistent mismatch shows up as a stale reading in the UI.
        }
      }
    );
  }

  subscribeTelemetry(onSample: (t: Telemetry) => void): () => void {
    this.telemetryListeners.add(onSample);
    return () => { this.telemetryListeners.delete(onSample); };
  }

  /* ------------------------- simple characteristics -------------------- */

  private async readChar(uuid: string): Promise<Uint8Array> {
    const ch = await this.requireDevice().readCharacteristicForService(GATT.SERVICE, uuid);
    if (!ch.value) throw new Error(`Empty read from ${uuid}`);
    return base64ToBytes(ch.value);
  }

  private async writeChar(uuid: string, bytes: Uint8Array): Promise<void> {
    await this.requireDevice().writeCharacteristicWithResponseForService(GATT.SERVICE, uuid, bytesToBase64(bytes));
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

  async readRawState(): Promise<RawEstimatorState | null> {
    try {
      return decodeRawState(await this.readChar(GATT.RAW_STATE));
    } catch {
      // Characteristic absent (pre-0.9.0 firmware), or a short read. Either
      // way there is nothing to store and nothing to complain about.
      return null;
    }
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
        const st = decodeOtaStatus(await this.readChar(GATT.OTA_STATUS));
        return { state: st.state as OtaState, received: st.received, total: st.total };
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
   * The device streams chunks and we ACK every ACK_INTERVAL so it does not
   * outrun the phone's notification queue — a real failure mode on Android,
   * where dropped notifications are silent.
   */
  private async bulkTransfer(
    op: BulkOp,
    args: number[],
    onProgress?: (p: TransportProgress) => void,
    label = 'Downloading'
  ): Promise<Uint8Array> {
    if (this.bulkBusy) throw new Error('Another transfer is already running');
    this.bulkBusy = true;
    const dev = this.requireDevice();

    try {
      return await new Promise<Uint8Array>((resolve, reject) => {
        const chunks = new Map<number, Uint8Array>();
        let expected = 0;
        let done = false;

        const finish = (fn: () => void) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          this.bulkSub?.remove();
          this.bulkSub = null;
          fn();
        };

        let timer = setTimeout(() => finish(() => reject(new Error(`${label} timed out`))), BULK_TIMEOUT_MS);
        const bump = () => {
          clearTimeout(timer);
          timer = setTimeout(() => finish(() => reject(new Error(`${label} stalled`))), BULK_TIMEOUT_MS);
        };

        this.bulkSub = dev.monitorCharacteristicForService(
          GATT.SERVICE, GATT.BULK_DATA,
          (err, ch) => {
            if (err) return finish(() => reject(err));
            if (!ch?.value) return;
            bump();
            let frame;
            try { frame = decodeBulkFrame(base64ToBytes(ch.value)); }
            catch (e) { return finish(() => reject(e as Error)); }

            switch (frame.type) {
              case BulkFrameType.Header:
                expected = frame.totalChunks;
                onProgress?.({ fraction: 0, label });
                break;

              case BulkFrameType.Chunk: {
                chunks.set(frame.chunkIndex, frame.payload);
                if (expected) onProgress?.({ fraction: chunks.size / expected, label });
                if (frame.chunkIndex % ACK_INTERVAL === ACK_INTERVAL - 1) {
                  this.writeChar(GATT.BULK_CTRL, encodeBulkRequest(BulkOp.Ack, frame.chunkIndex)).catch(() => {});
                }
                break;
              }

              case BulkFrameType.End: {
                // Assemble in index order; a gap means a dropped notification.
                const total = expected || chunks.size;
                const parts: Uint8Array[] = [];
                for (let i = 0; i < total; i++) {
                  const c = chunks.get(i);
                  if (!c) return finish(() => reject(new Error(`${label} incomplete — missing chunk ${i} of ${total}`)));
                  parts.push(c);
                }
                const size = parts.reduce((n, p) => n + p.length, 0);
                const out = new Uint8Array(size);
                let o = 0;
                for (const p of parts) { out.set(p, o); o += p.length; }
                onProgress?.({ fraction: 1, label });
                return finish(() => resolve(out));
              }

              case BulkFrameType.Error:
                return finish(() => reject(new Error(`Device refused the transfer (code ${frame.payload[0] ?? 0})`)));
            }
          }
        );

        this.writeChar(GATT.BULK_CTRL, encodeBulkRequest(op, ...args))
          .catch((e) => finish(() => reject(e)));
      });
    } finally {
      this.bulkBusy = false;
    }
  }

  async listCranks(sinceSeq = 0, onProgress?: (p: TransportProgress) => void): Promise<CrankEvent[]> {
    const blob = await this.bulkTransfer(BulkOp.ListCranks, [sinceSeq], onProgress, 'Reading crank events');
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
    const blob = await this.bulkTransfer(BulkOp.Samples, [sinceEpoch, untilEpoch], onProgress, 'Downloading history');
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
  }
}
