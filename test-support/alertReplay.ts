/**
 * The alert replay (plan B4.4 acceptance, C1, C2, C14, D51): evaluateAlerts and the alert pass's
 * raise / hold-open / resolve lifecycle over the real fixtures, crank by crank, hour by hour and row by
 * row, built the way the app builds each input.
 *
 * ⚠️ THE SAME FILE RUNS ON BATCH-1 HEAD (349b78c) AND ON MAIN (5fb267f). The "before" columns of
 * __tests__/fixtures/alertReplay_before.json were produced by copying this file into a `git archive` of
 * each commit (with that commit's own harness under test-support/backtest, patched only to expose the
 * charge replay's restedSeconds) and running `runAlertReplay`. So every app entry point that is new in
 * B3.x / B4.4 is reached by feature detection (adapters.entry / tryModule), never a static import, and
 * an absent one simply contributes no input - which is exactly what that commit's alert pass had.
 *
 * What each replay models (the store's runAlertPass, one pass per event):
 *  - soh: one pass right after each crank arrives (fleetHealth's refresh, replaySohAtEachCrank), the
 *    health result only, plus C2's 60-day silence after the last crank on the branch.
 *  - crank: one pass per crank with it as the newest record, its own waveform (lastCrankWave) and, on the
 *    branch, the log rows after it (no_start's D19 evidence).
 *  - soc: one pass per replay hour, connected and disconnected (replayChargeHourly), with the legacy
 *    SocState, and on the branch the displayed figure's qualifier and the withheld count's ceiling.
 *  - telemetry: one pass per logged row as a live frame (engine and charging taken as V >= 13.2 V, as the
 *    charge replay takes them; AT_REST otherwise; the temperature as the sensor reported it), with the
 *    sustain clock and the alternator_low mean-current tracker; a gap over 300 s between rows restarts
 *    both (no frames, no sustained condition).
 *  - parked (branch only): one pass per estimator read of an open park, parkedForAlert on that read.
 *  - tempSensor (branch only): one pass per hour with the fixture's temperature-sensor annotations.
 */
import { loadFixture } from './backtest/load';
import { replayChargeHourly, replaySohAtEachCrank } from './backtest/replay';
import { entry, tryModule } from './backtest/adapters';
import type { Fixture, FixtureCrank } from './backtest/types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ctx = Record<string, any>;
interface Cand { kind: string; severity: string; title: string; body: string }

const A = () => tryModule('src/domain/alerts') as any;
const ENGINE_V = 13.2;
const TF = { ENGINE_RUNNING: 0x01, AT_REST: 0x02, CHARGING: 0x04 };

/** The alert pass's lifecycle: what is open after a pass, given what was open before it. */
function pass(open: string[], cands: Cand[], ctx: Ctx): { open: string[]; raised: Cand[] } {
  const a = A();
  if (typeof a.alertPassPlan === 'function') {
    const p = a.alertPassPlan(open, cands, ctx);
    return { open: [...new Set<string>([...p.raise.map((c: Cand) => c.kind), ...p.keepOpen])].sort(), raised: p.raise };
  }
  const keep: string[] = a.kindsToKeepOpen(open, cands, ctx);
  return { open: [...new Set<string>([...cands.map((c) => c.kind), ...keep])].sort(), raised: cands };
}

const baseCtx = (now: number, over: Ctx = {}): Ctx => ({
  vehicleName: 'V', telemetry: null, socState: null, soh: null, recentCranks: [], installedAt: null, lastSeenAt: null, now, ...over,
});
const tag = (c: Cand) => `${c.kind}:${c.severity}`;

/* ---------------------------------------------------------------- soh */

export interface SohStep {
  seq: number; tS: number; band: string; soh: number | null; confidence: number;
  legacy: { soh: number | null; band: string; confidence: number } | null;
  precisionLo: number | null;
  precisionHi: number | null;
  /** The soh-family candidates of the pass, kind:severity. */
  cands: string[];
  /** soh_* kinds open after the pass. */
  open: string[];
  bodies: string[];
}

export function sohCrankReplay(fx: Fixture): SohStep[] {
  const a = A();
  let open: string[] = [];
  return replaySohAtEachCrank(fx).map((p) => {
    const ctx = baseCtx(p.tS, { soh: p.soh });
    const cands: Cand[] = a.evaluateAlerts(ctx).filter((c: Cand) => c.kind.startsWith('soh_'));
    const r = pass(open.filter((k) => k.startsWith('soh_')), cands, ctx);
    open = r.open;
    const s: any = p.soh;
    return {
      seq: p.seq, tS: p.tS, band: s.band, soh: Number.isFinite(s.soh) ? s.soh : null, confidence: s.confidence,
      legacy: s.legacy ? { soh: s.legacy.soh, band: s.legacy.band, confidence: s.legacy.confidence } : null,
      precisionLo: s.precisionLo ?? null, precisionHi: s.precisionHi ?? null,
      cands: cands.map(tag), open, bodies: cands.map((c) => c.body),
    };
  });
}

/* -------------------------------------------------------------- cranks */

function waveOf(fx: Fixture, seq: number): { tMs: number; volts: number; amps: number }[] | null {
  const w = fx.waveforms.find((x) => x.seq === seq);
  if (!w) return null;
  return w.tMs.map((t, i) => ({ tMs: t, volts: w.v[i], amps: w.i[i] }));
}

export interface CrankStep { seq: number; tS: number | null; cands: string[]; bodies: string[] }

export function crankAlertReplay(fx: Fixture): CrankStep[] {
  const a = A();
  const order = fx.cranks.filter((c) => c.epochS != null).sort((x, y) => (x.epochS! - y.epochS!) || (x.seq - y.seq));
  return order.map((c, i) => {
    const recent: FixtureCrank[] = order.slice(Math.max(0, i - 9), i + 1).reverse();
    const post = fx.samples
      .filter((r) => r.board_epoch_s > c.epochS! && r.board_epoch_s <= c.epochS! + 120)
      .map((r) => ({ epoch_s: r.board_epoch_s, volts: r.volts }));
    const ctx = baseCtx(c.epochS! + 60, { recentCranks: recent, lastCrankWave: waveOf(fx, c.seq), postCrankRows: post });
    const cands: Cand[] = a.evaluateAlerts(ctx).filter((x: Cand) => x.kind === 'no_start' || x.kind === 'crank_weak');
    return { seq: c.seq, tS: c.epochS, cands: cands.map(tag), bodies: cands.map((x) => x.body) };
  });
}

/* ----------------------------------------------------------------- soc */

export interface SocStep { t: number; cands: string[]; open: string[]; by: string[]; tier: string | null; bodies: string[] }

export function socHourlyReplay(fx: Fixture, mode: 'connected' | 'disconnected'): SocStep[] {
  const a = A();
  const pcq = entry<(...x: any[]) => any>('src/domain/socCharge', 'phoneCountQualified');
  const ceilingOf = entry<(...x: any[]) => number | null>('src/domain/alerts', 'countCeilingPct');
  const b = fx.header.battery;
  let open: string[] = [];
  return replayChargeHourly(fx, mode).map((h: any) => {
    const q = h.figure?.q ?? null;
    let chargeCeiling: { hiPct: number } | null = null;
    const st = h.state;
    if (pcq && ceilingOf && st?.count?.anchored && Number.isFinite(st.count.soc)) {
      const cq = pcq(st, { battery: b, cal: h.cal ?? null, chem: b.chemistry });
      const hi = ceilingOf(st.count.soc * 100, cq);
      chargeCeiling = hi != null ? { hiPct: hi } : null;
    }
    const ctx = baseCtx(h.t, { socState: st, charge: q, chargeCeiling, legacySeed: h.legacySeed ?? null });
    const cands: Cand[] = a.evaluateAlerts(ctx).filter((c: Cand) => c.kind.startsWith('soc_'));
    const by: string[] = typeof a.socLevel === 'function' ? a.socLevel(ctx).by : (cands.length ? ['legacy'] : []);
    const r = pass(open, cands, ctx);
    open = r.open;
    return { t: h.t, cands: cands.map(tag), open, by, tier: q?.tier ?? null, bodies: cands.map((c) => c.body) };
  });
}

/* ----------------------------------------------------------- telemetry */

export const TELEMETRY_KINDS = ['alternator_low', 'alternator_high', 'alternator_fault', 'temperature_extreme', 'sensor_fault', 'parasitic_drain'] as const;

export interface TelemetryReplay {
  /** Raise episodes (an alert opening) per kind. */
  episodes: Record<string, number>;
  /** Epoch of each episode's opening, per kind. */
  opened: Record<string, number[]>;
  /** One body per kind (the first episode's). */
  bodies: Record<string, string>;
  /** Each episode as [first row open, last row open], board epoch s, per kind. */
  intervals: Record<string, [number, number][]>;
}

export function telemetryReplay(fx: Fixture): TelemetryReplay {
  const a = A();
  const offsetCalOf = (tS: number) => {
    const reads = fx.calibration.filter((c) => c.read_at <= tS).sort((x, y) => x.read_at - y.read_at);
    const c = reads[reads.length - 1];
    return { deviceId: fx.header.device, zeroed: c?.zeroed === true, zeroTempC: c?.zero_temp_c ?? null,
      shuntMicroOhm: [...reads].reverse().find((r) => r.shunt_micro_ohm != null)?.shunt_micro_ohm ?? null };
  };
  const rows = fx.samples.filter((r) => r.volts != null).sort((x, y) => x.board_epoch_s - y.board_epoch_s);
  let open: string[] = [];
  let firstSeen: Record<string, number> = {};
  let tracker = a.EMPTY_AMPS_TRACKER;
  let prevT: number | null = null;
  const episodes: Record<string, number> = {};
  const opened: Record<string, number[]> = {};
  const bodies: Record<string, string> = {};
  const intervals: Record<string, [number, number][]> = {};
  for (const k of TELEMETRY_KINDS) { episodes[k] = 0; opened[k] = []; intervals[k] = []; }
  for (const r of rows) {
    const t = r.board_epoch_s;
    if (prevT != null && t - prevT > 300) { firstSeen = {}; tracker = a.EMPTY_AMPS_TRACKER; }
    prevT = t;
    const engine = (r.volts as number) >= ENGINE_V;
    const telemetry = {
      uptimeMs: 1, volts: r.volts, amps: r.amps, tempC: r.temp_raw, soc: null, soh: null, netAh: 0, crankCount: 0,
      flags: engine ? TF.ENGINE_RUNNING | TF.CHARGING : TF.AT_REST, receivedAt: t,
    };
    const cal = offsetCalOf(t);
    const base = baseCtx(t, { telemetry, zeroed: cal.zeroed, offsetCal: cal, tempValid: r.temp_c != null });
    const observed: string[] = a.sustainObservations(base);
    firstSeen = a.updateFirstSeen(firstSeen, observed, t);
    tracker = a.updateAmpsTracker(tracker, observed.includes('alternator_low'), r.amps);
    const ctx = { ...base, firstSeen, altLowMeanAmps: a.trackerMeanA(tracker) };
    const cands: Cand[] = a.evaluateAlerts(ctx).filter((c: Cand) => (TELEMETRY_KINDS as readonly string[]).includes(c.kind));
    const before = new Set(open);
    const p = pass(open, cands, ctx);
    for (const k of p.open) {
      if (!before.has(k) && k in episodes) {
        episodes[k]++; opened[k].push(t);
        const c = cands.find((x) => x.kind === k);
        if (c && !bodies[k]) bodies[k] = c.body;
        intervals[k].push([t, t]);
      } else if (before.has(k) && k in intervals) {
        intervals[k][intervals[k].length - 1][1] = t;
      }
    }
    open = p.open;
  }
  return { episodes, opened, bodies, intervals };
}

/* ------------------------------------------------- parked (branch only) */

export interface ParkedStep { readAt: number; kind: string; drawA: number | null; bandA: number | null; cands: string[] }

export function parkedReplay(fx: Fixture): ParkedStep[] | null {
  const parkedForAlert = entry<(x: any) => any>('src/domain/alertInputs', 'parkedForAlert');
  const parkRowWindow = entry<(r: any, n: number) => { fromS: number; toS: number } | null>('src/domain/alertInputs', 'parkRowWindow');
  if (!parkedForAlert || !parkRowWindow) return null;
  const a = A();
  const anns = fx.annotations.map((x, i) => ({
    id: `${fx.header.device}:${x.kind}:${x.from_s}:${i}`, device_id: fx.header.device, kind: x.kind, from_s: x.from_s, to_s: x.to_s,
    source: x.source, detector: null, detector_version: null, params: x.params ?? null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
  }));
  const out: ParkedStep[] = [];
  for (const read of fx.estimator) {
    const win = parkRowWindow(read, read.read_at);
    if (!win) continue;
    const reads = fx.calibration.filter((c) => c.read_at <= read.read_at).sort((x, y) => x.read_at - y.read_at);
    const c = reads[reads.length - 1];
    const cal = { deviceId: fx.header.device, zeroed: c?.zeroed === true, zeroTempC: c?.zero_temp_c ?? null, shuntMicroOhm: c?.shunt_micro_ohm ?? null };
    const rows = fx.samples.filter((r) => r.board_epoch_s >= win.fromS && r.board_epoch_s <= win.toS + 600)
      .map((r) => ({ epoch_s: r.board_epoch_s, temp_c: r.temp_c, volts: r.volts }));
    const parked = parkedForAlert({ read, nowS: read.read_at, cal, calibratedAt: c?.calibrated_at ?? null, rows, annotations: anns, ratedAh: fx.header.battery.rated_ah });
    const ctx = baseCtx(read.read_at, { parked, zeroed: cal.zeroed });
    const cands: Cand[] = a.evaluateAlerts(ctx).filter((x: Cand) => x.kind === 'parasitic_drain');
    out.push({ readAt: read.read_at, kind: parked?.kind ?? 'none', drawA: parked?.drawA ?? null, bandA: parked?.bandA ?? null, cands: cands.map(tag) });
  }
  return out;
}

/* --------------------------------------------- temp sensor (branch only) */

export function tempSensorReplay(fx: Fixture, stepS = 3600): { t: number; cands: string[]; body: string | null }[] | null {
  const open = entry<(anns: any[], id: string) => any>('src/domain/alertInputs', 'openTempSensorFault');
  if (!open) return null;
  const a = A();
  const from = Math.ceil(fx.header.period.from_s / stepS) * stepS;
  const out: { t: number; cands: string[]; body: string | null }[] = [];
  for (let t = from; t <= fx.header.period.to_s; t += stepS) {
    // What the phone's annotation table holds at t: annotations begun by then, still open at t.
    const anns = fx.annotations.filter((x) => x.from_s <= t).map((x, i) => ({
      id: String(i), device_id: fx.header.device, kind: x.kind, from_s: x.from_s, to_s: x.to_s != null && x.to_s <= t ? x.to_s : null,
      source: x.source, detector: null, detector_version: null, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
    }));
    const ctx = baseCtx(t, { tempSensorFault: open(anns, fx.header.device), hardware: 'V1' });
    const cands: Cand[] = a.evaluateAlerts(ctx).filter((x: Cand) => x.kind === 'temp_sensor_fault');
    out.push({ t, cands: cands.map(tag), body: cands[0]?.body ?? null });
  }
  return out;
}

/* --------------------------------------------------------------- all */

export const ALERT_REPLAY_FIXTURES = ['441d644f733a_20260929_20261020', '441d644f7402_20260925_20261002'] as const;

export interface AlertReplay {
  fixture: string;
  soh: SohStep[];
  crank: CrankStep[];
  soc: { connected: SocStep[]; disconnected: SocStep[] };
  telemetry: TelemetryReplay;
}

export function runAlertReplay(name: string): AlertReplay {
  const fx = loadFixture(name);
  return {
    fixture: name,
    soh: sohCrankReplay(fx),
    crank: crankAlertReplay(fx),
    soc: { connected: socHourlyReplay(fx, 'connected'), disconnected: socHourlyReplay(fx, 'disconnected') },
    telemetry: telemetryReplay(fx),
  };
}

/** Raise episodes per kind over a lifecycle series (an open set per step). */
export function episodesOf(steps: readonly { open: string[] }[]): Record<string, number> {
  const out: Record<string, number> = {};
  let prev = new Set<string>();
  for (const s of steps) {
    for (const k of s.open) if (!prev.has(k)) out[k] = (out[k] ?? 0) + 1;
    prev = new Set(s.open);
  }
  return out;
}

/** Steps at which each kind is open, per kind. */
export function openCounts(steps: readonly { open: string[] }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of steps) for (const k of s.open) out[k] = (out[k] ?? 0) + 1;
  return out;
}
