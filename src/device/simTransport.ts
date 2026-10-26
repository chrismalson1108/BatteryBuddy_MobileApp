/**
 * Simulator transport — drives a SimEngine on a timer and presents it through
 * the same Transport interface the BLE stack implements.
 *
 * Latency and failure are deliberately simulated. A transport that always
 * succeeds instantly trains the UI to assume it will, and then the first real
 * BLE connection exposes every missing loading and error state at once.
 *
 * ⚠️ IT GOES THROUGH THE CODEC NOW (appA:APP-13, W1-066). This used to hand
 * the engine's objects straight to the app - no bytes, no frames, no CRC, no
 * xferId - so a developer could change a wire offset, run the app against the
 * simulator, see correct numbers on every screen, and ship it; and every bulk-
 * path bug in the audit was invisible here by construction. Every read below
 * is encoded with the encoders whose bytes the firmware's packers mirror,
 * split into bulk frames, reassembled through the same BulkAssembler
 * bleTransport uses, and decoded with the same decoders. A contract change
 * breaks the simulator too, which is the point.
 *
 * One consequence that is a feature: the slow log's current is DECI-AMPS on
 * the wire, so a 28 mA parasitic draw reads 0.0 A here exactly as it does from
 * the board. The simulator can no longer show a number the wire cannot carry.
 */

import {
  OtaState, Command, OcvMethod, SIZE, BulkFrameType,
  type RawEstimatorState, type CrankEvent, type DeviceConfig, type DeviceInfo, type DeviceStatus,
  type LogSample, type Telemetry, type WaveformPoint, type WifiLink, type WifiScan,
} from './contract';
import {
  decodeBulkFrame, decodeCrankEvent, decodeDeviceInfo, decodeLogSamples, decodeRawState, decodeStatus,
  decodeWaveform, encodeBulkFrame, encodeCrankEvent, encodeDeviceInfo, encodeLogSamples, encodeRawState,
  encodeStatus, encodeWaveform, decodeWifiLink, decodeWifiScan, encodeWifiLink, encodeWifiScan, parseCalArg,
} from './codec';
import { BulkAssembler } from './bulkAssembler';
import { ConsoleAssembler, consoleLineProblem, splitConsoleReply, type ConsoleReplyFlags } from './consoleOut';
import { SimEngine, type SimOptions, type SimScenario } from './simEngine';
import { sendFirmware, type OtaLink, type SendOptions } from '../domain/otaTransfer';
import { StateEmitter, type ConnectionState, type Scanner, type DiscoveredDevice, type Transport, type TransportProgress, type WaveformAxis } from './transport';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Bulk chunk payload the simulated board emits. The frame's length byte caps it at 255. */
const SIM_BULK_PAYLOAD = 240;

export interface SimTransportOptions extends SimOptions {
  /**
   * Emit {phase: 'disconnected'} this long after each connect(), as a real
   * board that resets every 13-14 s did on 2026-09-28. Off by default.
   */
  dropAfterMs?: number;
  /** Flip one payload byte of this chunk index in every transfer, so its CRC fails. Off by default. */
  corruptChunk?: number;
  /** On each injected drop, advance the engine's reboot counter (RawState.reboots). Off by default. */
  rebootOnDrop?: boolean;
}

export class SimTransport implements Transport {
  readonly kind = 'sim' as const;
  readonly id: string;
  readonly engine: SimEngine;

  private emitter = new StateEmitter();
  private listeners = new Set<(t: Telemetry) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private dropTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTick = Date.now();
  /** Simulated BLE round-trip latency, ms. */
  private latency = 120;
  private readonly faults: { dropAfterMs?: number; corruptChunk?: number; rebootOnDrop?: boolean };
  /** Mirrors the firmware's ++g_xfer_id: every transfer and every Error frame gets a fresh one. */
  private xferId = 0;

  constructor(opts: SimTransportOptions = {}) {
    const { dropAfterMs, corruptChunk, rebootOnDrop, ...engineOpts } = opts;
    this.faults = { dropAfterMs, corruptChunk, rebootOnDrop };
    this.engine = new SimEngine(engineOpts);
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
    this.armDrop();
  }

  async disconnect(): Promise<void> {
    this.disarmDrop();
    this.stopStreaming();
    this.emitter.set({ phase: 'disconnected' });
  }

  /** The injected fault: the link goes away with no error, as a board reset looks from the phone. */
  private armDrop() {
    this.disarmDrop();
    const ms = this.faults.dropAfterMs;
    if (ms == null || ms <= 0) return;
    this.dropTimer = setTimeout(() => {
      this.dropTimer = null;
      this.stopStreaming();
      if (this.faults.rebootOnDrop) this.engine.noteReboot();
      this.emitter.set({ phase: 'disconnected' });
    }, ms);
  }

  private disarmDrop() {
    if (this.dropTimer) { clearTimeout(this.dropTimer); this.dropTimer = null; }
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

  /* ---- remote console (ConsoleLine -> CONSOLE_OUT) ---- *
   * ⚠️ A CANNED STAND-IN, NOT Console.cpp. No real command runs here; a few
   * lines give fixed answers so the screen's send / one-at-a-time / reassembly
   * path can be walked: `help` (multi-frame), the board's denylist (REFUSED,
   * same text as RemoteConsole.h), `sim truncate` (TRUNCATED on every frame),
   * `sim silent` (one empty LAST frame), `sim shuffle` (frames out of order),
   * `sim drop` (seq 1 lost), `sim slow` (frames 1.2 s apart, so the
   * one-at-a-time lock can be seen). Anything else is echoed. A line sent while a
   * reply is still going out is answered busy, as the board's third line is.
   */
  private consoleListeners = new Set<(text: string, flags: ConsoleReplyFlags) => void>();
  private consoleAsm = new ConsoleAssembler((text, flags) => { for (const l of this.consoleListeners) l(text, flags); });
  private consoleSending = false;
  private readonly consoleEpoch = Date.now();
  private consoleFreeAt = 0;

  subscribeConsoleOutput(onReply: (text: string, flags: ConsoleReplyFlags) => void): () => void {
    this.consoleListeners.add(onReply);
    return () => { this.consoleListeners.delete(onReply); };
  }

  private runConsoleLine(arg: Uint8Array) {
    const line = String.fromCharCode(...arg);
    // The board's LOG prefix, "[   millis] " since boot; the sim counts from this transport's creation.
    const stamp = () => `[${String(Date.now() - this.consoleEpoch).padStart(8)}] `;
    let frames: Uint8Array[];
    let order: number[] | null = null;
    let gapMs = 25;
    const words = line.trim().toLowerCase().split(/[ \t]+/);
    const starts = (e: string) => e.split(' ').every((w, i) => words[i] === w);
    if (this.consoleSending) {
      // Not queued: answered out of band, as the board answers a line it cannot hold.
      frames = splitConsoleReply('refused: busy - a line arrived while another was still queued; it was NOT run. '
        + 'Wait for the LAST frame before sending the next line.\r\n', { refused: true });
    } else if (['crash erase', 'zero force'].some(starts)) {
      frames = splitConsoleReply('refused: not available over the remote console (console-only by design, see Console.cpp)\r\n', { refused: true });
    } else if (['log csv', 'crank csv', 'crank dump'].some(starts)) {
      frames = splitConsoleReply('refused: bulk export - use serial for log csv / crank csv / crank dump\r\n', { refused: true });
    } else if (starts('help')) {
      const cmds = ['status', 'read', 'cal', 'cal volts <V>', 'cal shunt <ohm> [--ref]', 'cal self <mA> [--bypass]',
        'cal itc <n>', 'cal reset', 'zero', 'zero force', 'zero measure [n]', 'window', 'crash', 'log csv', 'crank csv'];
      frames = splitConsoleReply(stamp() + 'SIMULATED BOARD - canned help, not Console.cpp\r\n'
        + cmds.map((c) => `${stamp()}  ${c.padEnd(26)} (simulated)\r\n`).join(''));
    } else if (starts('sim truncate')) {
      frames = splitConsoleReply(Array.from({ length: 40 }, (_, i) => `${stamp()}line ${i} of a long export\r\n`).join('')
        + '...[output truncated -- use serial for bulk exports]\r\n', { truncated: true });
    } else if (starts('sim silent')) {
      frames = splitConsoleReply('');
    } else if (starts('sim slow')) {
      frames = splitConsoleReply(Array.from({ length: 40 }, (_, i) => `${stamp()}slow reply line ${i}\r\n`).join(''));
      gapMs = 1200;
    } else if (starts('sim shuffle') || starts('sim drop')) {
      frames = splitConsoleReply(Array.from({ length: 20 }, (_, i) => `${stamp()}frame-test line ${i}\r\n`).join(''));
      const last = frames.length - 1;
      // shuffle: seq 0 still opens the reply and LAST still closes it; the middle arrives reversed.
      // drop: seq 1 never arrives.
      order = starts('sim shuffle')
        ? [0, ...frames.map((_, i) => i).slice(1, last).reverse(), last]
        : frames.map((_, i) => i).filter((i) => i !== 1);
    } else {
      frames = splitConsoleReply(`${stamp()}sim: '${line}' - simulated board, no Console.cpp to run it\r\n`);
    }
    // Replies never interleave: each one goes out after the last has finished,
    // as the board's single pump sends them.
    const seq = (order ?? frames.map((_, i) => i)).map((i) => frames[i]);
    const start = Math.max(Date.now(), this.consoleFreeAt) + 40;
    const end = start + seq.length * gapMs;
    this.consoleFreeAt = end;
    this.consoleSending = true;
    seq.forEach((f, i) => setTimeout(() => {
      this.consoleAsm.push(f);
      // Free once the LAST reply queued has gone out (a later one moves consoleFreeAt on).
      if (i === seq.length - 1 && this.consoleFreeAt === end) this.consoleSending = false;
    }, start - Date.now() + i * gapMs));
  }

  /* ------------------------- simple characteristics -------------------- */

  async readInfo(): Promise<DeviceInfo> {
    await sleep(this.latency);
    return decodeDeviceInfo(encodeDeviceInfo(this.engine.info));
  }
  /**
   * Config is NOT round-tripped: encodeConfig deliberately zeroes the
   * calibration provenance (the device is the authority on it), so passing the
   * simulated board's config through it would un-zero the board and fire the
   * "never zeroed" warning against hardware that has no channel to zero.
   */
  async readConfig(): Promise<DeviceConfig> { await sleep(this.latency); return { ...this.engine.config }; }
  async writeConfig(c: DeviceConfig): Promise<void> { await sleep(this.latency * 2); this.engine.setConfig(c); }
  async readStatus(): Promise<DeviceStatus> {
    await sleep(this.latency);
    return decodeStatus(encodeStatus(this.engine.status));
  }

  /* --------------------------- bulk transfer -------------------------- */

  /**
   * Frame a blob the way Ble.cpp's pumpBulk does - Header, chunks, End, one
   * xferId - then feed the frames through decodeBulkFrame and BulkAssembler
   * exactly as bleTransport's monitor callback does. Progress is paced so the
   * UI's loading states are still exercised.
   */
  private async bulkTransfer(blob: Uint8Array, label: string, onProgress?: (p: TransportProgress) => void): Promise<Uint8Array> {
    const xferId = ++this.xferId & 0xffff;
    const total = Math.ceil(blob.length / SIM_BULK_PAYLOAD);
    const frames: Uint8Array[] = [];
    frames.push(encodeBulkFrame({ type: BulkFrameType.Header, xferId, chunkIndex: 0, totalChunks: total, payload: new Uint8Array(0) }));
    for (let i = 0; i < total; i++) {
      const f = encodeBulkFrame({
        type: BulkFrameType.Chunk, xferId, chunkIndex: i, totalChunks: total,
        payload: blob.subarray(i * SIM_BULK_PAYLOAD, Math.min(blob.length, (i + 1) * SIM_BULK_PAYLOAD)),
      });
      // The injected fault: one payload byte flipped AFTER sealing, so the
      // frame's CRC no longer matches and decodeBulkFrame throws, as it would
      // for a notification the stack mangled.
      if (this.faults.corruptChunk === i) f[8] ^= 0xff;
      frames.push(f);
    }
    frames.push(encodeBulkFrame({ type: BulkFrameType.End, xferId, chunkIndex: total, totalChunks: total, payload: new Uint8Array(0) }));

    const asm = new BulkAssembler(label, null);
    const pauseEvery = Math.max(1, Math.ceil(total / 6));
    for (let i = 0; i < frames.length; i++) {
      if (i % pauseEvery === 0) await sleep(this.latency / 2);
      const r = asm.feed(decodeBulkFrame(frames[i]));
      if (!r) continue;
      if (r.error) throw r.error;
      if (r.progress != null) onProgress?.({ fraction: r.progress, label });
      if (r.done) return r.done;
    }
    throw new Error(`${label} ended without an End frame`);
  }

  async listCranks(sinceSeq = 0, onProgress?: (p: TransportProgress) => void): Promise<CrankEvent[]> {
    const all = this.engine.listCranks(sinceSeq);
    // The record layout follows the simulated board's contract version, as
    // bleTransport picks it from DeviceInfo.
    const size = this.engine.info.contractVersion >= 2 ? SIZE.CRANK_RECORD : SIZE.CRANK_RECORD_V1;
    const blob = new Uint8Array(all.length * size);
    all.forEach((c, i) => blob.set(encodeCrankEvent(c, size), i * size));
    const out = await this.bulkTransfer(blob, 'Reading crank events', onProgress);
    const cranks: CrankEvent[] = [];
    for (let o = 0; o + size <= out.length; o += size) cranks.push(decodeCrankEvent(out, o, size));
    return cranks;
  }

  async getWaveform(seq: number, axis?: WaveformAxis, onProgress?: (p: TransportProgress) => void): Promise<WaveformPoint[]> {
    const wf = this.engine.getWaveform(seq);
    if (!wf) throw new Error(`No waveform stored for crank #${seq}`);
    const blob = await this.bulkTransfer(encodeWaveform(wf), 'Downloading waveform', onProgress);
    // The axis belongs to the crank record the caller holds, as over BLE.
    const n = blob.length / SIZE.WAVEFORM_SAMPLE;
    return decodeWaveform(blob, axis?.durationMs ?? n * 8, axis?.bucketMs, axis?.prePoints ?? 0);
  }

  async getSamples(sinceEpoch = 0, untilEpoch = Number.MAX_SAFE_INTEGER, onProgress?: (p: TransportProgress) => void): Promise<LogSample[]> {
    const all = this.engine.getSamples(sinceEpoch, untilEpoch);
    const blob = await this.bulkTransfer(encodeLogSamples(all), 'Downloading history', onProgress);
    return decodeLogSamples(blob);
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

  /**
   * null for a simulated 4 MB build, as discovery answers on a real one; a
   * wifi16 sim board goes through the 84-byte frame, so the offsets the
   * setup screen reads are the codec's, not a shortcut's.
   */
  async readWifiLink(): Promise<WifiLink | null> {
    const w = this.engine.wifi;
    if (!w) return null;
    await sleep(this.latency);
    return decodeWifiLink(encodeWifiLink(w.link(Date.now())));
  }

  async readWifiScan(): Promise<WifiScan | null> {
    const w = this.engine.wifi;
    if (!w) return null;
    await sleep(this.latency);
    const s = w.scan(Date.now());
    return decodeWifiScan(encodeWifiScan(s.state, s.networks, s.seen));
  }

  /** The simulated board reports plausible accumulators so the storage and
   *  export paths can be exercised without hardware - through the 124-byte
   *  packet, so the offsets are exercised too. */
  async readRawState(): Promise<RawEstimatorState | null> {
    await sleep(this.latency);
    const raw: RawEstimatorState = {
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
      // A counter now, not the constant 3 - see SimEngine.noteReboot.
      reboots: this.engine.reboots,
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
    return decodeRawState(encodeRawState(raw));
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
      case Command.ConsoleLine: if (arg && consoleLineProblem(String.fromCharCode(...arg)) == null) this.runConsoleLine(arg); break;
      // The simulated board has no real amplifier offset, so zeroing always
      // succeeds - which is what lets the success path be exercised without a car.
      // An unforced zero clears ZERO_FORCED (calpol::onZeroStored). The
      // simulated board always has a usable temperature, so the no-temperature
      // zero (0x1a) stamps and is unforced exactly like 0x10, as on the board.
      case Command.ZeroCurrent:
      case Command.ZeroCurrentNoTemp:
        this.engine.setConfig({ ...this.engine.config, zeroed: true, zeroTempC: 25, zeroForced: false });
        break;
      // The bench override (0x1b) stamps when it can and is ALWAYS forced; there
      // is no band or 2 A ceiling here to waive.
      case Command.ZeroCurrentBenchOverride:
        this.engine.setConfig({ ...this.engine.config, zeroed: true, zeroTempC: 25, zeroForced: true });
        break;
      // ZeroCurrentForce (0x18) falls through to nothing: the forced zero is
      // serial-console only (2026-10-25) and the board drops its handler.
      // ⚠️ THE CALIBRATION OPCODES (0x13-0x17, 0x1c) ARE A STAND-IN, NOT THE BOARD'S
      // LOGIC. They refuse what calcmd::parse refuses and move the Config
      // fields the real ones move, so the Developer Mode screen's
      // poll-and-diff can be walked; the values are not AdcSense/Calib's
      // (there is no ADC: cal volts assumes the board read 12.60 V, and none
      // of Calib's range checks are applied).
      case Command.CalVolts:
      case Command.CalShunt:
      case Command.CalSelf:
      case Command.CalItc:
      case Command.CalTemp:
      case Command.CalReset: {
        const req = parseCalArg(cmd, arg);
        if (!req) break;
        const c = this.engine.config;
        const now = Math.floor(Date.now() / 1000);
        // The 0.34 provenance fields, which the default sim config does not state.
        const prov = { itcCountsPerC: c.itcCountsPerC ?? 0, shuntVerified: c.shuntVerified ?? false,
          zeroForced: c.zeroForced ?? false, selfCurrentSet: c.selfCurrentSet ?? false };
        let next: DeviceConfig = { ...c, ...prov };
        if (cmd === Command.CalVolts) {
          next = { ...next, vGainPpm: Math.round((req.value / 12.6 - 1) * 1e6), voltsCalibrated: true, calibratedAt: now };
        } else if (cmd === Command.CalShunt) {
          next = { ...next, shuntMicroOhm: Math.round(req.value * 1e6), shuntVerified: req.flag };
        } else if (cmd === Command.CalSelf) {
          next = { ...next, selfCurrentSet: req.value !== 0 && req.flag };
        } else if (cmd === Command.CalItc) {
          next = { ...next, itcCountsPerC: Math.round(req.value * 10) / 10 };
        } else if (cmd === Command.CalTemp) {
          // offset = applied - raw, as the board computes it; only the date is on the wire.
          // Refused as TempSense::calibrateTemp / Calib::setTempOffsetC refuse: -45..85, |offset| <= 10.
          const offset = req.value - this.engine.rawTempC();
          if (req.value < -45 || req.value > 85 || Math.abs(offset) > 10) break;
          this.engine.tempOffsetC = offset;
          next = { ...next, calibratedAt: now };
        } else {
          this.engine.tempOffsetC = 0;   // `cal reset` clears it too (Calib::reset)
          next = { ...next, shuntMicroOhm: 100, vGainPpm: 0, vOffsetUv: 0, voltsCalibrated: false, zeroed: false,
            calibrationComplete: false, zeroCounts: 0, zeroTempC: null, calibratedAt: 0,
            itcCountsPerC: 0, shuntVerified: false, zeroForced: false, selfCurrentSet: false };
        }
        next.calibrationComplete = next.voltsCalibrated && next.zeroed;
        this.engine.setConfig(next);
        break;
      }
      // ⚠️ THE FIVE WiFi OPCODES REACH ONLY A wifi16 SIM BOARD. A 4 MB build
      // has no case for them (it logs "unhandled command"), so `engine.wifi`
      // is null there and they fall through to nothing, as on the board.
      case Command.StartWifiProv: this.engine.wifi?.startScan(Date.now()); break;
      case Command.SetWifi: if (arg) this.engine.wifi?.setCredentials(arg, Date.now()); break;
      case Command.SetUplinkToken: if (arg) this.engine.wifi?.setToken(arg, Date.now()); break;
      case Command.WifiTestNow: this.engine.wifi?.testNow(Date.now()); break;
      case Command.ForgetWifi: this.engine.wifi?.forget(Date.now()); break;
      // ⚠️ THE REAL BOARD LOGS FactoryReset AND DOES NOTHING (lead amendment
      // A09); the simulator treats it like Reboot, which is "sim reboots, real
      // board ignores" - a known divergence, recorded in contract.ts.
      case Command.Reboot:
      case Command.FactoryReset:
        this.disarmDrop();
        this.emitter.set({ phase: 'disconnected' });
        this.stopStreaming();
        this.engine.noteReboot();
        await sleep(1200);
        this.startStreaming();
        this.emitter.set({ phase: 'ready' });
        this.armDrop();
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

  /**
   * `wifi16`: the board runs the wifi16 build on a 16 MB module (SimOptions.wifi16),
   * so the WiFi setup screen can be walked without hardware. The other three are
   * 4 MB builds, like every board in the field today.
   */
  static readonly FLEET: { deviceId: string; name: string; scenario: SimScenario; wifi16?: boolean }[] = [
    { deviceId: 'aabbcc010203', name: 'BBUD-0203', scenario: 'healthy' },
    { deviceId: 'aabbcc040506', name: 'BBUD-0506', scenario: 'aging' },
    { deviceId: 'aabbcc070809', name: 'BBUD-0809', scenario: 'failing' },
    { deviceId: 'aabbcc0a0b0c', name: 'BBUD-0B0C', scenario: 'healthy', wifi16: true },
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
