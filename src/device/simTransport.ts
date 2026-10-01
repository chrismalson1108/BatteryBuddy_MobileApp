/**
 * Simulator transport — drives a SimEngine on a timer and presents it through
 * the same Transport interface the BLE stack implements.
 *
 * Latency and failure are deliberately simulated. A transport that always
 * succeeds instantly trains the UI to assume it will, and then the first real
 * BLE connection exposes every missing loading and error state at once.
 */

import { OtaState, Command, OcvMethod, type RawEstimatorState, type CrankEvent, type DeviceConfig, type DeviceInfo, type DeviceStatus, type LogSample, type Telemetry, type WaveformPoint } from './contract';
import { SimEngine, type SimOptions, type SimScenario } from './simEngine';
import { sendFirmware, type OtaLink, type SendOptions } from '../domain/otaTransfer';
import { StateEmitter, type ConnectionState, type Scanner, type DiscoveredDevice, type Transport, type TransportProgress, type WaveformAxis } from './transport';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class SimTransport implements Transport {
  readonly kind = 'sim' as const;
  readonly id: string;
  readonly engine: SimEngine;

  private emitter = new StateEmitter();
  private listeners = new Set<(t: Telemetry) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTick = Date.now();
  /** Simulated BLE round-trip latency, ms. */
  private latency = 120;

  constructor(opts: SimOptions = {}) {
    this.engine = new SimEngine(opts);
    this.id = `sim:${this.engine.info.deviceId}`;
  }

  get state(): ConnectionState { return this.emitter.value; }
  onConnectionChange(cb: (s: ConnectionState) => void) { return this.emitter.subscribe(cb); }

  async connect(): Promise<void> {
    this.emitter.set({ phase: 'connecting' });
    await sleep(this.latency * 3);
    this.emitter.set({ phase: 'discovering' });
    await sleep(this.latency * 2);
    this.startStreaming();
    this.emitter.set({ phase: 'ready' });
  }

  async disconnect(): Promise<void> {
    this.stopStreaming();
    this.emitter.set({ phase: 'disconnected' });
  }

  private startStreaming() {
    if (this.timer) return;
    this.lastTick = Date.now();
    this.timer = setInterval(() => {
      const now = Date.now();
      const dt = (now - this.lastTick) / 1000;
      this.lastTick = now;
      const t = this.engine.tick(dt);
      for (const l of this.listeners) l(t);
    }, 200);
  }

  private stopStreaming() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  subscribeTelemetry(onSample: (t: Telemetry) => void): () => void {
    this.listeners.add(onSample);
    return () => { this.listeners.delete(onSample); };
  }

  async readInfo(): Promise<DeviceInfo> { await sleep(this.latency); return this.engine.info; }
  async readConfig(): Promise<DeviceConfig> { await sleep(this.latency); return { ...this.engine.config }; }
  async writeConfig(c: DeviceConfig): Promise<void> { await sleep(this.latency * 2); this.engine.setConfig(c); }
  async readStatus(): Promise<DeviceStatus> { await sleep(this.latency); return { ...this.engine.status }; }

  async listCranks(sinceSeq = 0, onProgress?: (p: TransportProgress) => void): Promise<CrankEvent[]> {
    const all = this.engine.listCranks(sinceSeq);
    // Mimic the chunked pull so progress UI is exercised.
    const perChunk = 5;
    const chunks = Math.max(1, Math.ceil(all.length / perChunk));
    for (let i = 0; i < chunks; i++) {
      await sleep(this.latency / 2);
      onProgress?.({ fraction: (i + 1) / chunks, label: `Reading crank events ${Math.min((i + 1) * perChunk, all.length)}/${all.length}` });
    }
    return all;
  }

  async getWaveform(seq: number, _axis?: WaveformAxis, onProgress?: (p: TransportProgress) => void): Promise<WaveformPoint[]> {
    const wf = this.engine.getWaveform(seq);
    if (!wf) throw new Error(`No waveform stored for crank #${seq}`);
    const chunks = 6;
    for (let i = 0; i < chunks; i++) {
      await sleep(this.latency / 2);
      onProgress?.({ fraction: (i + 1) / chunks, label: 'Downloading waveform' });
    }
    return wf;
  }

  async getSamples(sinceEpoch = 0, untilEpoch = Number.MAX_SAFE_INTEGER, onProgress?: (p: TransportProgress) => void): Promise<LogSample[]> {
    const all = this.engine.getSamples(sinceEpoch, untilEpoch);
    const chunks = Math.max(1, Math.ceil(all.length / 200));
    for (let i = 0; i < Math.min(chunks, 10); i++) {
      await sleep(this.latency / 3);
      onProgress?.({ fraction: (i + 1) / Math.min(chunks, 10), label: 'Downloading history' });
    }
    return all;
  }

  /* ------------------------------ firmware ---------------------------- */

  /**
   * The simulated board takes updates, so the whole flow — progress, the
   * reboot, the version changing — can be walked in the simulator without
   * hardware. That matters more than usual here: the real thing takes about
   * 75 seconds, bricks a board if it goes wrong, and cannot be made to drop a
   * write on demand.
   */
  async supportsOta(): Promise<boolean> { return true; }

  /** The simulated board reports plausible accumulators so the storage and
   *  export paths can be exercised without hardware. */
  async readRawState(): Promise<RawEstimatorState | null> {
    await sleep(this.latency);
    return {
      version: 1,
      anchored: true,
      // The simulated board speaks 0.28: both validity bits set, resting.
      flags: 0x03, estimatorsRan: true, parkRestIsNet: true,
      carState: 1,
      capacityAh: this.engine.config.ratedAh,
      minFreeHeap: 150_000,
      tripChgAs: 4820.5,
      tripDsgAs: -1260.25,
      gainsChg: [0.70, 0.80, 0.91, 0.88],
      gainsDsg: [1.00, 1.00, 1.00, 1.00],
      lastOcvVolts: 12.55,
      lastOcvTempC: 21.5,
      lastOcvEpoch: Math.floor(Date.now() / 1000) - 3600,
      lastOcvRestedS: 7200,
      stateSavedAt: Math.floor(Date.now() / 1000) - 600,
      reboots: 3,
      ratedCca: 650,
      // A simulated rest that has passed 65 minutes but not 12 hours, so the
      // extrapolated path is what the app exercises without hardware.
      ocvMethod: OcvMethod.Extrapolated,
      ocvV0: 12.264, ocvV1: 12.296, ocvV2: 12.310,
      ocvExtrapolated: 12.3209,
      // ⚠️ A HEALTHY QUIESCENT DRAW, NOT A FAULT. 25 mA over 7200 quiescent
      // seconds is 180 As. The simulator must not sit permanently above the
      // warning threshold, or every developer sees the parasitic alert and
      // stops reading it - which is how a real one gets ignored.
      parkAs: -240.0,
      parkSeconds: 7500,
      parkRestAs: -180.0,
      parkRestSeconds: 7200,
      parkOpen: true,
          // The simulated board rests too, so the OCV countdown on the
      // diagnostics screen can be exercised without sitting in a car park.
      resting: true,
      restedS: 42 * 60,
};
  }

  async installFirmware(image: Uint8Array, publishedCrc32: number | null, opts: SendOptions = {}): Promise<void> {
    let received = 0;
    const link: OtaLink = {
      begin: async (total, crc) => {
        await sleep(this.latency);
        this.otaCrc = crc;
        received = 0;
      },
      writeChunk: async (offset, data) => {
        // Paced to roughly the real thing: with-response BLE is about one
        // write per connection event, ~16 KB/s. Without a delay the progress
        // bar jumps straight to 100% and never gets looked at.
        await sleep(1);
        if (offset !== received) return;      // refuse a gap, as the device does
        received += data.length;
      },
      readStatus: async () => ({ state: OtaState.Receiving, received, total: image.length }),
      finish: async () => {
        await sleep(this.latency);
        // The simulated board "reboots" into the new image: the version it
        // reports changes, which is what the app checks afterwards.
        this.engine.setFirmwareVersion(this.pendingFirmwareVersion ?? '0.7.0');
      },
      abort: async () => { received = 0; },
    };
    await sendFirmware(link, image, publishedCrc32, opts);
  }

  /** Set before installFirmware so the simulated reboot reports the right version. */
  pendingFirmwareVersion: string | null = null;
  private otaCrc = 0;

  async sendCommand(cmd: Command, arg?: Uint8Array): Promise<void> {
    await sleep(this.latency);
    const dv = arg ? new DataView(arg.buffer, arg.byteOffset, arg.byteLength) : null;
    switch (cmd) {
      case Command.ZeroCoulomb: this.engine.zeroCoulomb(dv?.getUint16(0, true) ?? 1000); break;
      case Command.ClearCranks: this.engine.clearCranks(); break;
      case Command.ForgetWifi: this.engine.forgetWifi(); break;
      // The simulated board has no real amplifier offset, so zeroing always
      // succeeds - which is what lets the success path be exercised without a car.
      case Command.ZeroCurrent:
        this.engine.setConfig({ ...this.engine.config, zeroed: true, zeroTempC: 25 });
        break;
      case Command.SetWifi: {
        if (arg) {
          const ssidLen = arg[0];
          let ssid = '';
          for (let i = 0; i < ssidLen; i++) ssid += String.fromCharCode(arg[1 + i]);
          await sleep(900); // provisioning takes a moment on real hardware
          this.engine.setWifi(ssid);
        }
        break;
      }
      case Command.Reboot:
      case Command.FactoryReset:
        this.emitter.set({ phase: 'disconnected' });
        this.stopStreaming();
        await sleep(1200);
        this.startStreaming();
        this.emitter.set({ phase: 'ready' });
        break;
      default: break;
    }
  }

  /* ---- simulator-only controls, used by the demo panel ---- */
  startEngine(runSeconds?: number) { return this.engine.startEngine(runSeconds); }
  setScenario(s: SimScenario) { this.engine.setScenario(s); }
  advanceHours(h: number) { this.engine.advanceHours(h); }
  setTimeScale(x: number) { this.engine.timeScale = x; }
}

/** Discovery for simulated devices — one per scenario would be noise, so we
 *  advertise a small fleet that makes the fleet view meaningful on first run. */
export class SimScanner implements Scanner {
  readonly kind = 'sim' as const;
  private timer: ReturnType<typeof setTimeout> | null = null;

  static readonly FLEET: { deviceId: string; name: string; scenario: SimScenario }[] = [
    { deviceId: 'aabbcc010203', name: 'BBUD-0203', scenario: 'healthy' },
    { deviceId: 'aabbcc040506', name: 'BBUD-0506', scenario: 'aging' },
    { deviceId: 'aabbcc070809', name: 'BBUD-0809', scenario: 'failing' },
  ];

  async start(onFound: (d: DiscoveredDevice) => void): Promise<void> {
    let i = 0;
    const emit = () => {
      if (i >= SimScanner.FLEET.length) return;
      const f = SimScanner.FLEET[i++];
      onFound({ id: `sim:${f.deviceId}`, deviceId: f.deviceId, name: f.name, rssi: -45 - i * 12, kind: 'sim' });
      this.timer = setTimeout(emit, 450);
    };
    this.timer = setTimeout(emit, 350);
  }

  stop() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
}
