/**
 * Simulated BatteryBuddy device.
 *
 * This is not a stub that returns canned numbers — it runs a small physical
 * model of a 12 V lead-acid battery in a vehicle, so the app exercises the same
 * code paths it will with real hardware: real OCV/SoC behaviour, real surface
 * charge after a drive, real crank waveforms with an inrush transient, and real
 * degradation as internal resistance grows.
 *
 * That matters for two reasons: the app can be built and demonstrated with no
 * board present, and a fault (a failing battery, a bad alternator, a parasitic
 * drain) can be demonstrated on command rather than waited for.
 */

import {
  CFlag,
  CHARGING_VOLTS,
  Chemistry,
  TFlag,
  WAVEFORM_POINTS,
  WifiState,
  type CrankEvent,
  type DeviceConfig,
  type DeviceInfo,
  type DeviceStatus,
  type LogSample,
  type Telemetry,
  type WaveformPoint,
} from './contract';
import { crankDemandFactor, ocvFromSoc, socFromOcv } from '../domain/chemistry';
import { expectedNewResistance } from '../domain/estimation';
import { SimWifi } from './simWifi';

/**
 * The simulator's CHARGING flag for a terminal voltage: strictly above the
 * board's own CHARGING_VOLTS (13.2 V), as the firmware's Unknown-state
 * fallback is (contract.ts telemetryFlagsForCarState). It used chemistry.ts's
 * separate 13.3 V CHARGING_VOLTAGE, which is gone (plan B1.6).
 */
export function simChargingFlag(volts: number): number {
  return volts > CHARGING_VOLTS ? TFlag.CHARGING : 0;
}

export type SimScenario =
  | 'healthy'
  | 'aging'
  | 'failing'
  | 'parasitic-drain'
  | 'alternator-fault'
  | 'deep-discharged';

export interface SimProfile {
  scenario: SimScenario;
  /** Multiplier on the battery's as-new internal resistance. 1 = new. */
  resistanceMultiplier: number;
  /** Key-off current draw, amps. Healthy is ~0.02–0.05 A. */
  parasiticA: number;
  /** Regulated alternator voltage while running. */
  alternatorV: number;
  /** Fraction of rated capacity still available. */
  capacityFraction: number;
  startSoc: number;
  ambientC: number;
}

/**
 * Health is defined as the ratio of as-new resistance to current resistance, so
 * these multipliers map directly onto the health percentage the app will show:
 * 1.0 -> 100%, 1.35 -> ~74%, 2.2 -> ~45%. Chosen so the three demo vehicles land
 * cleanly in the good / watch / replace bands.
 */
export const SCENARIOS: Record<SimScenario, Omit<SimProfile, 'scenario'>> = {
  healthy:            { resistanceMultiplier: 1.0, parasiticA: 0.028, alternatorV: 14.2, capacityFraction: 1.0,  startSoc: 0.92, ambientC: 22 },
  aging:              { resistanceMultiplier: 1.35, parasiticA: 0.035, alternatorV: 14.1, capacityFraction: 0.82, startSoc: 0.80, ambientC: 22 },
  failing:            { resistanceMultiplier: 2.2, parasiticA: 0.040, alternatorV: 14.0, capacityFraction: 0.58, startSoc: 0.62, ambientC: 5  },
  'parasitic-drain':  { resistanceMultiplier: 1.15, parasiticA: 0.320, alternatorV: 14.2, capacityFraction: 0.95, startSoc: 0.70, ambientC: 20 },
  'alternator-fault': { resistanceMultiplier: 1.08, parasiticA: 0.030, alternatorV: 12.9, capacityFraction: 0.92, startSoc: 0.55, ambientC: 20 },
  'deep-discharged':  { resistanceMultiplier: 1.7, parasiticA: 0.030, alternatorV: 14.2, capacityFraction: 0.60, startSoc: 0.22, ambientC: 12 },
};

type Mode = 'parked' | 'cranking' | 'running';

export interface SimOptions {
  deviceId?: string;
  scenario?: SimScenario;
  config?: Partial<DeviceConfig>;
  /** Simulated seconds per real second. 1 = real time; 600 = 10 min/s. */
  timeScale?: number;
  /** Seed the device with plausible history so charts are not empty on first run. */
  seedHistory?: boolean;
  /**
   * What version the simulated board reports.
   *
   * Defaults BELOW the current firmware on purpose: the simulator's job here
   * is to exercise the update path, and a board already on the newest build is
   * never offered one. It was a hardcoded '0.9.0', which is ahead of anything
   * that has ever been released and made the flow unreachable in the sim.
   */
  firmware?: string;
  /**
   * Simulate a 16 MB module running the wifi16 build: GATT.WIFI and
   * GATT.WIFI_SCAN exist (SimWifi) and DeviceInfo reports 16 MB. Off by
   * default - every simulated board is a 4 MB build unless asked, as every
   * board in the field is, and a 4 MB board ignores the WiFi opcodes.
   */
  wifi16?: boolean;
}

const DEFAULT_CONFIG: DeviceConfig = {
  chemistry: Chemistry.Flooded,
  ratedCca: 650,
  ratedAh: 60,
  reserveCapacityMin: 100,
  installedAt: Math.floor(Date.now() / 1000) - 400 * 86400,
  shuntMicroOhm: 100,      // 100 µΩ shunt => 300 A gives 30 mV
  vGainPpm: 0, vOffsetUv: 0,
  // The simulated board reports itself as fully calibrated, so the
  // 'never zeroed' warning does not fire against hardware that has no
  // current channel to zero.
  calibratedAt: 1_780_000_000, voltsCalibrated: true, zeroed: true,
  calibrationComplete: true, zeroTempC: 22,
  // ...and speaks 0.28's ADC provenance: CRC proven and enforced, a clean run.
  adcFlagsPresent: true, crcProven: true, crcEnforced: true,
  reinits: 0, crcBad: 0, zeroCounts: 0,
};

export class SimEngine {
  /** Applied by a simulated OTA reboot. */
  setFirmwareVersion(v: string) { this.info = { ...this.info, firmware: v }; }

  /**
   * How many times the simulated board has come up. Starts at the 3 the
   * simulator always reported, and advances when SimTransport is told to
   * reboot on a drop - so the store's "the board rebooted, refetch the last
   * six hours" path is reachable without hardware (appA:APP-13).
   */
  reboots = 3;
  noteReboot() { this.reboots++; this.bootAt = this.simClock; this.restSeconds = 0; }

  info: DeviceInfo;
  config: DeviceConfig;
  status: DeviceStatus;
  profile: SimProfile;

  private mode: Mode = 'parked';
  private soc: number;
  private tempC: number;
  /**
   * The CalTemp sensor offset: added to every temperature the board REPORTS
   * (telemetry, the slow log, cranks), never to the physics, which runs on the
   * true temperature. Not on the wire, as on the board.
   */
  tempOffsetC = 0;
  /** The sensor's own reading before the offset - what `cal temp` subtracts from. */
  rawTempC(): number { return this.tempC; }
  private simClock: number;          // epoch seconds, simulated
  private bootAt: number;
  private netAh = 0;
  private crankSeq = 1;
  private cranks: CrankEvent[] = [];
  private waveforms = new Map<number, WaveformPoint[]>();
  private log: LogSample[] = [];
  private lastLogAt = 0;
  private restSeconds = 0;

  // crank-in-progress bookkeeping
  private crankT = 0;
  private crankDuration = 0;
  private crankPeakA = 0;
  private crankVRest = 0;
  private crankSamples: WaveformPoint[] = [];
  private crankWillStart = true;

  // running-mode bookkeeping
  private runT = 0;
  private runDuration = 0;

  timeScale: number;

  /** The wifi16 build's uplink, or null for a simulated 4 MB build (no GATT.WIFI). */
  readonly wifi: SimWifi | null;

  constructor(opts: SimOptions = {}) {
    const scenario = opts.scenario ?? 'healthy';
    this.profile = { scenario, ...SCENARIOS[scenario] };
    this.config = { ...DEFAULT_CONFIG, ...opts.config };
    this.timeScale = opts.timeScale ?? 1;
    this.soc = this.profile.startSoc;
    this.tempC = this.profile.ambientC;
    this.simClock = Math.floor(Date.now() / 1000);
    this.bootAt = this.simClock;

    this.info = {
      contractVersion: 1,
      deviceId: opts.deviceId ?? 'aabbcc010203',
      firmware: opts.firmware ?? '0.6.0',
      hardware: 'V1',
      sampleRateHz: 4000,
      crankCapacity: 200,
      flashMb: opts.wifi16 ? 16 : 4,
      // The simulator models a pre-0.29 board here: no crash report, exactly
      // what bytes 16-29 of zeros decode to.
      lastReset: null,
    };
    // ⚠️ STATUS'S WiFi BYTES STAY ZERO, wifi16 OR NOT - as on the real board
    // (plan 3.4). The uplink's state is GATT.WIFI, which SimWifi answers.
    this.status = {
      wifi: WifiState.Disabled, ssid: null, rssi: null, ip: null,
      lastErrorCode: 0, uptimeMs: 0, freeHeap: 210_000,
    };
    this.wifi = opts.wifi16 ? new SimWifi() : null;

    if (opts.seedHistory !== false) this.seedHistory();
  }

  /* ------------------------- physical model ------------------------- */

  /** As-new resistance for this battery, scaled by the scenario's ageing. */
  private get rInt(): number {
    const base = expectedNewResistance(this.config.ratedCca, this.config.chemistry);
    // Resistance also rises as the battery discharges, sharply below ~40%.
    const socPenalty = this.soc < 0.4 ? 1 + (0.4 - this.soc) * 1.8 : 1;
    return base * this.profile.resistanceMultiplier * socPenalty;
  }

  private get capacityAh(): number {
    return this.config.ratedAh * this.profile.capacityFraction;
  }

  /** Terminal voltage for a given current draw. */
  private terminalVolts(amps: number): number {
    const ocv = ocvFromSoc(this.soc, this.config.chemistry, this.tempC);
    return ocv + amps * this.rInt;
  }

  private noise(scale: number): number {
    return (Math.random() - 0.5) * scale;
  }

  /* ------------------------------ tick ------------------------------ */

  /** Advance the simulation. `realDt` is wall-clock seconds since the last call. */
  tick(realDt: number): Telemetry {
    const dt = realDt * this.timeScale;
    this.simClock += dt;

    // Ambient temperature drifts on a slow diurnal cycle.
    const hour = ((this.simClock / 3600) % 24);
    this.tempC = this.profile.ambientC + 6 * Math.sin(((hour - 9) / 24) * 2 * Math.PI) + this.noise(0.15);

    let amps: number;
    let volts: number;
    let flags = TFlag.CONFIG_VALID | TFlag.TIME_SYNCED;

    switch (this.mode) {
      case 'parked': {
        amps = -this.profile.parasiticA + this.noise(0.004);
        volts = this.terminalVolts(amps) + this.noise(0.004);
        this.restSeconds += dt;
        if (Math.abs(amps) < 0.5) flags |= TFlag.AT_REST;
        break;
      }
      case 'cranking': {
        this.crankT += dt;
        const t = this.crankT;
        const p = this.crankProfileAt(t);
        amps = p.amps;
        volts = this.terminalVolts(amps) + this.noise(0.01);
        flags |= TFlag.CRANK_IN_PROGRESS;
        this.crankSamples.push({ tMs: t * 1000, volts, amps });
        if (t >= this.crankDuration) this.finishCrank(volts);
        break;
      }
      case 'running': {
        this.runT += dt;
        // Alternator holds a regulated voltage; charge current tapers as the
        // battery fills, which is what a real bulk/absorption profile looks like.
        const headroom = Math.max(0, this.profile.alternatorV - this.terminalVolts(0));
        const accept = headroom / Math.max(1e-4, this.rInt);
        amps = Math.min(this.capacityAh * 0.4, accept) * (1 - 0.85 * Math.max(0, this.soc - 0.8) / 0.2);
        amps = Math.max(-5, amps) + this.noise(0.05);
        volts = Math.min(this.profile.alternatorV, this.terminalVolts(amps)) + this.noise(0.02);
        flags |= simChargingFlag(volts);
        flags |= TFlag.ENGINE_RUNNING;
        this.restSeconds = 0;
        if (this.runT >= this.runDuration) { this.mode = 'parked'; this.restSeconds = 0; }
        break;
      }
    }

    // Integrate charge.
    const dAh = (amps * dt) / 3600;
    this.netAh += dAh;
    this.soc = Math.max(0.02, Math.min(1, this.soc + dAh / this.capacityAh));

    // Slow log, once a simulated minute.
    if (this.simClock - this.lastLogAt >= 60) {
      this.lastLogAt = this.simClock;
      this.log.push({ epochS: Math.floor(this.simClock), volts, amps, tempC: this.tempC + this.tempOffsetC, soc: this.soc });
      if (this.log.length > 20_000) this.log.splice(0, 5000);
    }

    if (this.restSeconds > 1800) flags |= TFlag.SOC_VALID;
    else if (this.mode !== 'cranking') flags |= TFlag.SOC_VALID;
    if (this.cranks.length > 0) flags |= TFlag.SOH_VALID;

    this.status.uptimeMs = Math.floor((this.simClock - this.bootAt) * 1000);

    return {
      uptimeMs: this.status.uptimeMs,
      volts, amps, tempC: this.tempC + this.tempOffsetC,
      soc: this.soc,
      soh: null, // the app computes SoH from crank history; device leaves it null
      netAh: this.netAh,
      crankCount: this.cranks.length,
      flags,
      receivedAt: Date.now(),
    };
  }

  /* ----------------------------- cranking ---------------------------- */

  /** Current at time t into a crank: locked-rotor inrush decaying to a steady
   *  cranking draw, then release when the engine catches. */
  private crankProfileAt(t: number): { amps: number } {
    const steady = this.crankPeakA * 0.45;
    const inrush = this.crankPeakA * Math.exp(-t / 0.035);
    const base = -(steady + inrush);
    // Compression pulses — the starter loads unevenly as cylinders come up.
    const pulse = 1 + 0.12 * Math.sin(t * 2 * Math.PI * 7);
    return { amps: base * pulse };
  }

  /** Trigger a start. Returns false if the engine is already running. */
  startEngine(runSeconds = 900): boolean {
    if (this.mode !== 'parked') return false;
    this.mode = 'cranking';
    this.crankT = 0;
    this.crankVRest = this.terminalVolts(0);
    // Pre-trigger baseline. Real firmware keeps a rolling ring buffer and dumps
    // it into the record when the trigger fires, so the capture always contains
    // the moments BEFORE the collapse — otherwise there is nothing to measure
    // the collapse against.
    this.crankSamples = Array.from({ length: 24 }, (_, i) => ({
      tMs: -120 + (i / 23) * 120,
      volts: this.crankVRest + this.noise(0.003),
      amps: -this.profile.parasiticA,
    }));
    // Cold engines need more current, and a weak battery cranks longer.
    const demand = crankDemandFactor(this.tempC);
    this.crankPeakA = 190 * demand * (1 + (1 - this.profile.capacityFraction) * 0.25);
    this.crankDuration = 0.55 * demand * (this.profile.resistanceMultiplier > 2 ? 1.9 : 1);
    // A badly degraded battery in the cold may not start the car at all.
    this.crankWillStart = !(this.soc < 0.3 && this.profile.resistanceMultiplier > 2);
    if (!this.crankWillStart) this.crankDuration *= 2.5;
    this.runDuration = runSeconds;
    this.runT = 0;
    return true;
  }

  private finishCrank(_lastV: number) {
    const samples = this.crankSamples;
    const vMin = Math.min(...samples.map((s) => s.volts));
    const iPeak = Math.min(...samples.map((s) => s.amps));

    // Recovery tail: the engine catches, the starter releases and the
    // alternator comes up. Completes the story the chart tells.
    const tailStart = samples[samples.length - 1]?.tMs ?? 0;
    for (let i = 1; i <= 20; i++) {
      const tr = i / 20;
      samples.push({
        tMs: tailStart + tr * 180,
        volts: this.crankVRest + (this.profile.alternatorV - this.crankVRest) * Math.min(1, tr * 1.6),
        amps: 30 * tr,
      });
    }
    // Shift so the window starts at zero rather than at the pre-trigger offset.
    const t0 = samples[0]?.tMs ?? 0;
    const shifted = samples.map((p) => ({ ...p, tMs: p.tMs - t0 }));
    const decimated = decimatePreservingDip(shifted, WAVEFORM_POINTS);
    let flags = CFlag.WAVEFORM_STORED | CFlag.TEMP_VALID;
    if (this.restSeconds < 1800) flags |= CFlag.REST_UNCERTAIN;
    if (!this.crankWillStart) flags |= CFlag.NO_START;
    if (Math.abs(iPeak) > 3276) flags |= CFlag.CURRENT_CLIPPED;

    const dV = this.crankVRest - vMin;
    const dI = Math.abs(iPeak);
    const rMeasured = dI > 0 ? dV / dI : 0;

    const ev: CrankEvent = {
      seq: this.crankSeq++,
      uptimeMs: this.status.uptimeMs,
      epochS: Math.floor(this.simClock),
      vRest: this.crankVRest,
      vMin,
      iPeak,
      durationMs: Math.round(this.crankDuration * 1000),
      rInt: rMeasured,
      ccaEst: 0,
      tempC: this.tempC + this.tempOffsetC,
      sampleCount: decimated.length,
      // The simulator reports the same fixed axis the old firmware did, so the
      // fallback path in decodeWaveform stays exercised by the demo fleet.
      bucketMs: null,
      prePoints: 0,
      vMax: null, iMax: null, iAtVmin: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      flags,
    };
    this.cranks.unshift(ev);
    this.waveforms.set(ev.seq, decimated);
    if (this.cranks.length > this.info.crankCapacity) {
      const dropped = this.cranks.pop();
      if (dropped) this.waveforms.delete(dropped.seq);
    }

    this.mode = this.crankWillStart ? 'running' : 'parked';
    this.restSeconds = 0;
    this.crankSamples = [];
  }

  /* ------------------------------ history ---------------------------- */

  /** Populate plausible past history so first launch is not an empty app. */
  private seedHistory() {
    const days = 120;
    const now = Math.floor(Date.now() / 1000);
    // Resistance has been growing over the battery's life toward its current value.
    for (let d = days; d >= 1; d--) {
      const t = now - d * 86400;
      const aged = 1 + (this.profile.resistanceMultiplier - 1) * ((days - d) / days);
      const temp = this.profile.ambientC + 8 * Math.sin((d / 30) * Math.PI) + (Math.random() - 0.5) * 3;
      const startsToday = 1 + Math.floor(Math.random() * 3);
      for (let k = 0; k < startsToday; k++) {
        const base = expectedNewResistance(this.config.ratedCca, this.config.chemistry) * aged;
        const soc = 0.78 + Math.random() * 0.16;
        const vRest = ocvFromSoc(soc, this.config.chemistry, temp);
        const demand = crankDemandFactor(temp);
        const iPeak = -(190 * demand * 0.45 + 190 * demand * 0.35);
        const vMin = vRest + iPeak * base;
        this.cranks.push({
          seq: this.crankSeq++,
          uptimeMs: 0,
          epochS: t + k * 21600 + Math.floor(Math.random() * 3600),
          vRest, vMin, iPeak,
          durationMs: Math.round(550 * demand),
          rInt: (vRest - vMin) / Math.abs(iPeak),
          ccaEst: 0,
          tempC: temp,
          sampleCount: 0,
          // The simulator reports the same fixed axis the old firmware did, so the
          // fallback path in decodeWaveform stays exercised by the demo fleet.
          bucketMs: null,
          prePoints: 0,
          vMax: null, iMax: null, iAtVmin: null,
          tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
          flags: CFlag.TEMP_VALID,
        });
      }
      for (let h = 0; h < 24; h += 2) {
        this.log.push({
          epochS: t + h * 3600,
          volts: ocvFromSoc(0.8 + Math.random() * 0.15, this.config.chemistry, temp),
          amps: -this.profile.parasiticA,
          tempC: temp,
          soc: 0.8 + Math.random() * 0.15,
        });
      }
    }
    this.cranks.sort((a, b) => (b.epochS ?? 0) - (a.epochS ?? 0));
    // Respect the advertised ring-buffer size. Seeding past it reported more
    // events stored than the device claims it can hold.
    if (this.cranks.length > this.info.crankCapacity) {
      this.cranks.length = this.info.crankCapacity;
    }
    this.log.sort((a, b) => a.epochS - b.epochS);
    this.lastLogAt = this.simClock;
  }

  /* ------------------------------- reads ----------------------------- */

  listCranks(sinceSeq = 0): CrankEvent[] {
    return this.cranks.filter((c) => c.seq > sinceSeq);
  }

  getWaveform(seq: number): WaveformPoint[] | null {
    const stored = this.waveforms.get(seq);
    if (stored) return stored;
    const ev = this.cranks.find((c) => c.seq === seq);
    // Seeded history has no stored waveform; synthesize one from the record so
    // the detail screen still has something faithful to show.
    return ev ? synthesizeWaveform(ev) : null;
  }

  getSamples(sinceEpoch = 0, untilEpoch = Number.MAX_SAFE_INTEGER): LogSample[] {
    return this.log.filter((s) => s.epochS >= sinceEpoch && s.epochS <= untilEpoch);
  }

  /* ------------------------------ commands --------------------------- */

  setConfig(c: DeviceConfig) { this.config = { ...c }; }
  zeroCoulomb(socPermille: number) { this.netAh = 0; this.soc = socPermille / 1000; }
  clearCranks() { this.cranks = []; this.waveforms.clear(); }
  // setWifi / forgetWifi (which flipped STATUS to "Connected" with a LAN
  // address - the abandoned LAN design) are gone: no firmware ever did that.
  // A 4 MB sim board ignores the WiFi opcodes as the real one does, and a
  // wifi16 one routes them to `wifi` (SimTransport.sendCommand).
  setScenario(scenario: SimScenario) {
    this.profile = { scenario, ...SCENARIOS[scenario] };
    this.soc = this.profile.startSoc;
  }
  /** Jump the simulated clock forward — used by the demo controls. */
  advanceHours(h: number) {
    const dt = h * 3600;
    this.simClock += dt;
    const drain = (this.profile.parasiticA * dt) / 3600;
    this.soc = Math.max(0.02, this.soc - drain / this.capacityAh);
    this.restSeconds += dt;
  }
  get currentSoc() { return this.soc; }
  get currentMode() { return this.mode; }
}

/* --------------------------- helpers ------------------------------- */

/**
 * Decimate a high-rate capture to N points while preserving the voltage minimum
 * in each bucket. A naive every-Nth-sample decimation routinely drops the actual
 * dip, which is the one number the whole measurement depends on.
 */
export function decimatePreservingDip(samples: WaveformPoint[], n: number): WaveformPoint[] {
  if (samples.length <= n) return samples;
  const out: WaveformPoint[] = [];
  const bucket = samples.length / n;
  for (let i = 0; i < n; i++) {
    const lo = Math.floor(i * bucket);
    const hi = Math.min(samples.length, Math.floor((i + 1) * bucket));
    let worst = samples[lo];
    for (let j = lo; j < hi; j++) if (samples[j].volts < worst.volts) worst = samples[j];
    out.push(worst);
  }
  return out;
}

/**
 * Rebuild a plausible waveform from a crank record's summary statistics.
 *
 * The window deliberately spans more than the crank itself: a short rest
 * baseline before the starter engages, the crank, and the recovery once the
 * engine catches and the alternator picks up. Without the baseline the chart
 * opens at the bottom of the dip, and the one thing the reader is supposed to
 * see — the voltage collapsing — has already happened off-screen.
 */
function synthesizeWaveform(ev: CrankEvent): WaveformPoint[] {
  const crankMs = ev.durationMs;
  const preMs = Math.min(120, crankMs * 0.25);
  const tailMs = Math.min(180, crankMs * 0.3);
  const totalMs = preMs + crankMs + tailMs;

  const steady = Math.abs(ev.iPeak) * 0.55;
  const inrushPeak = Math.abs(ev.iPeak) - steady;
  const r = ev.rInt || 0.005;
  const pts: WaveformPoint[] = [];

  for (let i = 0; i < WAVEFORM_POINTS; i++) {
    const t = (i / (WAVEFORM_POINTS - 1)) * totalMs;
    let amps: number;
    let volts: number;

    if (t < preMs) {
      // At rest: key-off draw only, terminals sitting at the rest voltage.
      amps = -0.03;
      volts = ev.vRest;
    } else if (t < preMs + crankMs) {
      const tc = (t - preMs) / 1000;
      // Locked-rotor inrush decaying into a steady cranking draw, modulated by
      // the compression pulses as each cylinder comes up.
      amps = -(steady + inrushPeak * Math.exp(-tc / 0.035)) * (1 + 0.1 * Math.sin(tc * 2 * Math.PI * 7));
      volts = ev.vRest + amps * r;
    } else {
      // Engine caught: starter releases and the alternator takes over.
      const tr = (t - preMs - crankMs) / Math.max(1, tailMs);
      amps = 30 * tr;
      volts = ev.vRest + (14.2 - ev.vRest) * Math.min(1, tr * 1.6);
    }
    pts.push({ tMs: t, volts, amps });
  }
  return pts;
}
