/**
 * Application state.
 *
 * The UI reads everything from the local database; the live connection only
 * *feeds* that database. So a vehicle screen renders identically whether the
 * device is in range or the car has been parked at an airport for a week — the
 * difference is the freshness stamp, not an empty screen.
 */

import { create } from 'zustand';

import { Chemistry, Command, TFlag, type Telemetry } from '../device/contract';
import type { ConnectionState, DiscoveredDevice, Transport, TransportProgress } from '../device/transport';
import { SimTransport, SimScanner } from '../device/simTransport';
import type { SimScenario } from '../device/simEngine';
import * as DB from '../db';
import { baselineFromCranks, computeSoh, displaySoh, initialSocState, stepSoc, type SocState, type SohResult } from '../domain/estimation';
import { evaluateAlerts } from '../domain/alerts';

export interface VehicleSummary {
  vehicle: DB.VehicleRow;
  battery: DB.BatteryRow | null;
  device: DB.DeviceRow | null;
  soh: SohResult | null;
  socState: SocState | null;
  lastSample: DB.SampleRow | null;
  openAlerts: number;
  worstSeverity: 'info' | 'warn' | 'critical' | null;
}

interface AppState {
  ready: boolean;
  fleet: VehicleSummary[];
  alerts: DB.AlertRow[];

  /* connection */
  transport: Transport | null;
  connection: ConnectionState;
  telemetry: Telemetry | null;
  liveSoc: SocState | null;
  activeDeviceId: string | null;
  activeVehicleId: string | null;
  syncProgress: TransportProgress | null;
  lastError: string | null;
  /** Why the last background sync failed, or null. Never shown as a dialog. */
  autoSyncError: string | null;

  init(): Promise<void>;
  refreshFleet(): Promise<void>;
  connectTo(d: DiscoveredDevice, vehicleId: string | null): Promise<void>;
  disconnect(): Promise<void>;
  sync(): Promise<{ cranks: number; samples: number }>;
  /** Sync only if the device has something the phone does not. Never throws. */
  syncIfNeeded(periodic?: boolean): Promise<void>;
  sendCommand(cmd: Command, arg?: Uint8Array): Promise<void>;

  /* demo */
  seedDemoFleet(): Promise<void>;
  simStartEngine(): void;
  simSetScenario(s: SimScenario): void;
  simAdvanceHours(h: number): void;
  simSetTimeScale(x: number): void;
}

let telemetryUnsub: (() => void) | null = null;
// One autosync at a time. Telemetry arrives every 500 ms, so without this a
// slow transfer would be re-entered several times before the first finished.
let autoSyncInFlight = false;
let autoSyncTimer: ReturnType<typeof setInterval> | null = null;
let connUnsub: (() => void) | null = null;
let socPersistCounter = 0;

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  fleet: [],
  alerts: [],
  transport: null,
  connection: { phase: 'disconnected' },
  telemetry: null,
  liveSoc: null,
  activeDeviceId: null,
  activeVehicleId: null,
  syncProgress: null,
  lastError: null,
  autoSyncError: null,

  async init() {
    await DB.db();
    await get().refreshFleet();
    set({ ready: true });
  },

  async refreshFleet() {
    const vehicles = await DB.listVehicles();
    const alerts = await DB.listAlerts(false);
    const summaries: VehicleSummary[] = [];

    for (const vehicle of vehicles) {
      const battery = await DB.currentBattery(vehicle.id);
      const device = await DB.getDeviceForVehicle(vehicle.id);
      let soh: SohResult | null = null;
      let socState: SocState | null = null;
      let lastSample: DB.SampleRow | null = null;

      if (device) {
        const cranks = await DB.listCranks(device.device_id, 30, battery?.id ?? null);
        if (battery) {
          soh = computeSoh({
            cranks,
            ratedCca: battery.rated_cca ?? 600,
            chemistry: (battery.chemistry ?? 0) as Chemistry,
            baselineResistance: battery.baseline_resistance,
            installedAt: battery.installed_at,
          });
        }
        socState = await DB.loadSocState(device.device_id);
        const recent = await DB.listSamples(device.device_id, Math.floor(Date.now() / 1000) - 30 * 86400);
        lastSample = recent.length ? recent[recent.length - 1] : null;
      }

      const mine = alerts.filter((a) => a.vehicle_id === vehicle.id);
      const worst = mine.reduce<'info' | 'warn' | 'critical' | null>((w, a) => {
        if (a.severity === 'critical') return 'critical';
        if (a.severity === 'warn' && w !== 'critical') return 'warn';
        return w ?? (a.severity as any);
      }, null);

      summaries.push({ vehicle, battery, device, soh, socState, lastSample, openAlerts: mine.length, worstSeverity: worst });
    }

    // Worst health first — a fleet view exists so the problem finds you.
    summaries.sort((a, b) => {
      const sev = (s: VehicleSummary) => (s.worstSeverity === 'critical' ? 0 : s.worstSeverity === 'warn' ? 1 : 2);
      if (sev(a) !== sev(b)) return sev(a) - sev(b);
      // Unmeasured vehicles sort LAST rather than as perfectly healthy.
      // Ranking them among the measured ones asserts a health we do not have,
      // and `?? 1` put a vehicle with no usable cranks at the top of the fleet.
      const h = (s: VehicleSummary) => displaySoh(s.soh) ?? Number.POSITIVE_INFINITY;
      return h(a) - h(b);
    });

    set({ fleet: summaries, alerts });
  },

  async connectTo(d, vehicleId) {
    await get().disconnect();
    set({ lastError: null });

    let transport: Transport;
    if (d.kind === 'sim') {
      const seeded = SimScanner.FLEET.find((f) => f.deviceId === d.deviceId);
      transport = new SimTransport({
        deviceId: d.deviceId ?? undefined,
        scenario: seeded?.scenario ?? 'healthy',
        timeScale: 1,
      });
    } else {
      // Imported lazily: react-native-ble-plx has no implementation in Expo Go
      // or on web, and a top-level import would break those environments even
      // when the user never opens the BLE path.
      const { BleTransport } = require('../device/bleTransport') as typeof import('../device/bleTransport');
      transport = new BleTransport(d.id);
    }

    connUnsub = transport.onConnectionChange((s) => {
      set({ connection: s });
      if (s.phase === 'error') set({ lastError: s.message });
    });

    try {
      await transport.connect();
    } catch (e: any) {
      set({ lastError: e?.message ?? String(e) });
      throw e;
    }

    const info = await transport.readInfo();
    await DB.upsertDevice({
      device_id: info.deviceId,
      vehicle_id: vehicleId,
      firmware: info.firmware,
      hardware: info.hardware,
      transport: d.kind,
      peripheral_id: d.id,
      last_seen_at: Math.floor(Date.now() / 1000),
    });

    const persisted = await DB.loadSocState(info.deviceId);
    set({
      transport,
      activeDeviceId: info.deviceId,
      activeVehicleId: vehicleId,
      liveSoc: persisted ?? initialSocState(),
    });

    // Pair the phone's wall clock to the device uptime so undated crank events
    // captured while we were away can be placed on a timeline.
    await transport.sendCommand(Command.SetTime, u32(Math.floor(Date.now() / 1000)));

    let lastAt = Date.now();
    let lastKnownCrankCount = await DB.maxCrankSeq(info.deviceId);
    telemetryUnsub = transport.subscribeTelemetry((t) => {
      const now = Date.now();
      const dt = Math.min(60, (now - lastAt) / 1000);
      lastAt = now;

      const prev = get().liveSoc ?? initialSocState(t.soc ?? 0.5);
      const battery = get().fleet.find((f) => f.device?.device_id === info.deviceId)?.battery;
      // No reading, no step. Feeding 0 V into the OCV correction would drag
      // the estimate to empty every frame the ADC is absent.
      if (t.volts == null || t.amps == null) { set({ telemetry: t }); return; }
      const next = stepSoc(prev, {
        volts: t.volts,
        amps: t.amps,
        tempC: t.tempC,
        dtSeconds: dt,
        chemistry: (battery?.chemistry ?? Chemistry.Flooded) as Chemistry,
        capacityAh: battery?.rated_ah ?? 60,
        // The device's own engine state. Dropping these made every alternator
        // sample look like a rested battery — see SocStepInput.
        engineRunning: !!(t.flags & TFlag.ENGINE_RUNNING),
        charging: !!(t.flags & TFlag.CHARGING),
      });
      set({ telemetry: t, liveSoc: next });

      // The device's lifetime crank counter. When it moves past what we have
      // stored there is a new event to pull, and this is the only signal the
      // app gets - there is no notification for it in the contract.
      if (t.crankCount > lastKnownCrankCount) {
        lastKnownCrankCount = t.crankCount;
        void get().syncIfNeeded();
      }

      // Persist every ~30 samples rather than every sample — the estimate must
      // survive an app restart, but not at the cost of a write per 200 ms.
      if (++socPersistCounter % 30 === 0) void DB.saveSocState(info.deviceId, next);
    });

    await DB.setDeviceClock(info.deviceId, Math.floor(Date.now() / 1000), 0);
    await get().refreshFleet();

    // ⚠️ AND A PERIODIC SAFETY NET, BECAUSE ONE SIGNAL IS NOT ENOUGH. The
    // telemetry trigger below depends on the device's crank counter being
    // truthful, and it was not: firmware before ca9ddd5 seeded that counter
    // below its ADC gate, so a board with a dead ADC reported 0 while holding
    // records on flash. The app compared 0 against its own 0, concluded there
    // was nothing to fetch, and the user had to press Sync now. Any single edge
    // can be missed - a dropped frame, a reconnect, a counter that lies - so a
    // slow unconditional re-check makes every one of those self-heal within a
    // couple of minutes instead of never.
    autoSyncTimer = setInterval(() => { void get().syncIfNeeded(true); }, 120000);

    // ⚠️ SYNC ON CONNECT, AND AGAIN WHENEVER THE DEVICE SAYS THERE IS SOMETHING
    // NEW. sync() had exactly one caller - a button on the vehicle screen - so
    // connecting downloaded nothing and a crank taken on the driveway stayed on
    // the board until somebody thought to press it. The device already tells us
    // in every telemetry frame: crankCount is its lifetime counter, so a value
    // above the highest seq we hold means there are records to fetch.
    void get().syncIfNeeded();
  },

  // Fetches only when the device's counter is ahead of what the phone holds, so
  // it is cheap to call from anywhere and safe to call often. Never throws -
  // an autosync that surfaces an error dialog is worse than one that retries.
  async syncIfNeeded(periodic = false) {
    const { transport, activeDeviceId, syncProgress } = get();
    if (!transport || !activeDeviceId || syncProgress) return;
    if (autoSyncInFlight) return;
    // A periodic pass asks the device for anything past our highest seq. That
    // is a small transfer when there is nothing new - the device answers with
    // an empty list - so it is cheap enough to run unconditionally rather than
    // trusting a counter that has already been wrong once.
    void periodic;
    autoSyncInFlight = true;
    try {
      await get().sync();
      set({ autoSyncError: null });
    } catch (e: any) {
      // ⚠️ RECORDED, NOT SWALLOWED. An autosync must not raise a dialog over
      // whatever the user is doing, but a bare `catch {}` means a board that
      // reports a stored crank and an app that shows none look identical to a
      // board with no cranks - there is nothing anywhere to explain the gap.
      // The vehicle screen renders this where the crank list would be.
      set({ autoSyncError: e?.message ?? String(e) });
    } finally {
      autoSyncInFlight = false;
    }
  },

  async disconnect() {
    if (autoSyncTimer) { clearInterval(autoSyncTimer); autoSyncTimer = null; }
    telemetryUnsub?.(); telemetryUnsub = null;
    connUnsub?.(); connUnsub = null;
    const { transport, activeDeviceId, liveSoc } = get();
    if (activeDeviceId && liveSoc) await DB.saveSocState(activeDeviceId, liveSoc);
    await transport?.disconnect();
    set({ transport: null, telemetry: null, connection: { phase: 'disconnected' }, activeDeviceId: null, activeVehicleId: null });
  },

  async sync() {
    const { transport, activeDeviceId, activeVehicleId } = get();
    if (!transport || !activeDeviceId) throw new Error('Not connected');
    set({ syncProgress: { fraction: 0, label: 'Starting' } });

    try {
      const battery = activeVehicleId ? await DB.currentBattery(activeVehicleId) : null;

      const since = await DB.maxCrankSeq(activeDeviceId);
      const cranks = await transport.listCranks(since, (p) => set({ syncProgress: p }));
      const nCranks = await DB.insertCranks(activeDeviceId, battery?.id ?? null, cranks);

      // If this battery has no baseline yet and it was commissioned as new,
      // adopt the earliest measured resistance as the anchor for all future SoH.
      if (battery && battery.baseline_resistance == null && cranks.length) {
        const all = await DB.listCranks(activeDeviceId, 200, battery.id);
        const med = baselineFromCranks(all);
        if (med != null) {
          await DB.updateBattery(battery.id, { baseline_resistance: med, baseline_source: 'first-cranks' });
        }
      }

      const lastSamples = await DB.listSamples(activeDeviceId, Math.floor(Date.now() / 1000) - 90 * 86400);
      const sinceEpoch = lastSamples.length ? lastSamples[lastSamples.length - 1].epoch_s + 1 : 0;
      const samples = await transport.getSamples(sinceEpoch, undefined, (p) => set({ syncProgress: p }));
      const nSamples = await DB.insertSamples(activeDeviceId, samples);

      await DB.rollupAndPrune(activeDeviceId);
      await DB.upsertDevice({ device_id: activeDeviceId, transport: transport.kind, last_seen_at: Math.floor(Date.now() / 1000) });
      await get().refreshFleet();
      await runAlertPass();
      await get().refreshFleet();

      return { cranks: nCranks, samples: nSamples };
    } finally {
      set({ syncProgress: null });
    }
  },

  async sendCommand(cmd, arg) {
    const { transport } = get();
    if (!transport) throw new Error('Not connected');
    await transport.sendCommand(cmd, arg);
  },

  /* ------------------------------- demo ------------------------------- */

  async seedDemoFleet() {
    const existing = await DB.listVehicles();
    if (existing.length) return;

    const specs: { name: string; make: string; model: string; year: number; scenario: SimScenario; cca: number; ah: number; chem: Chemistry; ageDays: number }[] = [
      { name: 'Daily driver',  make: 'Honda',     model: 'Civic',    year: 2019, scenario: 'healthy', cca: 600, ah: 55, chem: Chemistry.Flooded, ageDays: 180 },
      { name: 'Work truck',    make: 'Ford',      model: 'F-150',    year: 2016, scenario: 'aging',   cca: 750, ah: 72, chem: Chemistry.AGM,     ageDays: 900 },
      { name: 'Weekend car',   make: 'Subaru',    model: 'Outback',  year: 2014, scenario: 'failing', cca: 650, ah: 60, chem: Chemistry.Flooded, ageDays: 1500 },
    ];

    for (let i = 0; i < specs.length; i++) {
      const s = specs[i];
      const vid = await DB.createVehicle({ name: s.name, make: s.make, model: s.model, year: s.year });
      const deviceId = SimScanner.FLEET[i].deviceId;
      await DB.upsertDevice({ device_id: deviceId, vehicle_id: vid, transport: 'sim', label: SimScanner.FLEET[i].name, firmware: '0.9.0', hardware: 'V1', last_seen_at: Math.floor(Date.now() / 1000) });
      const installedAt = Math.floor(Date.now() / 1000) - s.ageDays * 86400;
      const bid = await DB.createBattery({
        vehicle_id: vid, device_id: deviceId, chemistry: s.chem,
        rated_cca: s.cca, rated_ah: s.ah, reserve_capacity_min: 100,
        group_size: i === 1 ? '65' : '35', brand: ['Interstate', 'DieHard', 'EverStart'][i],
        installed_at: installedAt,
      });

      // Pull the simulated device's seeded history straight into the database so
      // the fleet has real charts and real SoH on first launch.
      const t = new SimTransport({ deviceId, scenario: s.scenario, config: { ratedCca: s.cca, ratedAh: s.ah, chemistry: s.chem, installedAt } });
      const cranks = await t.listCranks(0);
      await DB.insertCranks(deviceId, bid, cranks);
      const samples = await t.getSamples(0);
      await DB.insertSamples(deviceId, samples);
      await DB.rollupAndPrune(deviceId, 14);

      // Store waveforms only for the most recent handful of events, which is
      // how the real device behaves: flash is finite, so the ring buffer keeps
      // full captures for recent starts and summary records for everything
      // older. Older events legitimately show "summary only".
      const WAVEFORM_RETENTION = 8;
      for (const c of cranks.slice(0, WAVEFORM_RETENTION)) {
        const wf = t.engine.getWaveform(c.seq);
        if (wf?.length) {
          await DB.saveWaveform(deviceId, c.seq, wf.map((p, i) => ({
            ...p,
            tMs: (i / Math.max(1, wf.length - 1)) * c.durationMs,
          })));
        }
      }

      // Seed the charge estimate from the logged history's last reading, so
      // the fleet shows a real (and honestly qualified) figure on first launch
      // rather than three dashes.
      if (samples.length) {
        const last = samples[samples.length - 1];
        await DB.saveSocState(deviceId, {
          soc: last.soc ?? 0.8,
          confidence: 0.72,
          restedSeconds: 6 * 3600,
          secondsSinceAnchor: 18 * 3600,
          driftAh: 2,
        });
      }

      const med = baselineFromCranks(cranks);
      if (med != null) {
        await DB.updateBattery(bid, { baseline_resistance: med, baseline_source: 'first-cranks' });
      }
    }

    await get().refreshFleet();
    await runAlertPass();
    await get().refreshFleet();
  },

  simStartEngine() {
    const t = get().transport;
    if (t instanceof SimTransport) t.startEngine();
  },
  simSetScenario(s) {
    const t = get().transport;
    if (t instanceof SimTransport) t.setScenario(s);
  },
  simAdvanceHours(h) {
    const t = get().transport;
    if (t instanceof SimTransport) t.advanceHours(h);
  },
  simSetTimeScale(x) {
    const t = get().transport;
    if (t instanceof SimTransport) t.setTimeScale(x);
  },
}));

/* ---------------------------------------------------------------- */

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, true);
  return b;
}

/** Evaluate every vehicle against the alert rules and persist what fires. */
export async function runAlertPass(): Promise<number> {
  const state = useApp.getState();
  let raised = 0;
  for (const f of state.fleet) {
    if (!f.device) continue;
    const cranks = await DB.listCranks(f.device.device_id, 10, f.battery?.id ?? null);
    const live = state.activeDeviceId === f.device.device_id ? state.telemetry : null;
    const candidates = evaluateAlerts({
      vehicleName: f.vehicle.name,
      telemetry: live,
      socState: f.socState,
      soh: f.soh,
      recentCranks: cranks,
      installedAt: f.battery?.installed_at ?? null,
      lastSeenAt: f.device.last_seen_at,
    });
    for (const c of candidates) {
      const id = await DB.raiseAlert({
        vehicle_id: f.vehicle.id,
        device_id: f.device.device_id,
        kind: c.kind,
        severity: c.severity,
        title: c.title,
        body: c.body,
      });
      if (id) raised++;
    }
  }
  return raised;
}
