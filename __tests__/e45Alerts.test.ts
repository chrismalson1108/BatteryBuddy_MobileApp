/**
 * OPEN_WORK E45 (A4): the alert, AGM and chemistry fixes, pinned on the REAL rows E44 named
 * (fixtures/e45Alerts_2026-11.json, bb-read 2026-11-20). Each block replays what the app judged and shows the old rule
 * raising where the new one does not (or the reverse, for the advisory), on both cars where the bug could recur.
 *
 * These are in-sample regression pins on the very rows that exposed each fault, not accuracy evidence.
 */
import { CHEMISTRY_LABEL, Chemistry, TFlag, type Telemetry } from '../src/device/contract';
import {
  AGM_ADVISORY, NEW_BATTERY_DAYS, SUSTAIN_ALTERNATOR_FAULT_S, evaluateAlerts, sustainObservations, updateFirstSeen,
  type AlertContext, type Candidate,
} from '../src/domain/alerts';
import {
  AGM_RESCAN_S, MOVING_MIN_FIXES, agmChargingEvidence, boardOnCar, chargingHoursCached, isReplacementInstall, movingDuring, openParkOf,
  pointRuleQuietS, PARK_READ_FRESH_S, type ChargingHour,
} from '../src/domain/alertInputs';
import { MIN_QUIESCENT_S, pointRuleSeverity } from '../src/domain/parasitic';
import {
  CHARGE_EFFICIENCY, OCV_SOC_METHOD, OCV_TABLE, chargeAcceptance, ocvMvPerPct, ocvSlopeHint, ocvSocMethod,
} from '../src/domain/chemistry';
import { isPhoneSocMethod } from '../src/domain/restReadings';
import type { SocState, SohResult } from '../src/domain/estimation';
import type { DqAnnotation } from '../src/domain/dataQuality';

const FX = require('./fixtures/e45Alerts_2026-11.json');

type Row = { epoch_s: number; volts: number; amps: number; temp_c: number | null };
type Read = { read_at: number; park_seconds: number; park_rest_seconds: number; park_rest_as: number; park_open: boolean; park_rest_net: boolean };

const telem = (r: { volts: number; amps: number; temp_c?: number | null }, flags: number, at: number): Telemetry => ({
  uptimeMs: 1, volts: r.volts, amps: r.amps, tempC: r.temp_c ?? 25, soc: null, soh: null, netAh: 0, crankCount: 0,
  flags, receivedAt: at * 1000,
});
const legacySoc = (restedSeconds: number): SocState => ({
  soc: 0.7, confidence: 0.9, restedSeconds, secondsSinceAnchor: 0, driftAh: 0, anchored: true,
} as SocState);
const ctx = (over: Partial<AlertContext>): AlertContext => ({
  vehicleName: 'Car', telemetry: null, socState: null, soh: null, recentCranks: [], installedAt: null, lastSeenAt: null, ...over,
});
const kindsOf = (c: AlertContext) => evaluateAlerts(c).map((a) => a.kind);
const one = (c: AlertContext, kind: string): Candidate | undefined => evaluateAlerts(c).find((a) => a.kind === kind);

/** What the firmware's classifier sends for a parked frame: AT_REST under 2 A (CarState.h Resting / ParkedActive). */
const parkedFlags = (r: Row) => (Math.abs(r.amps) < 2 ? TFlag.AT_REST : 0);
/** The newest read at or before t. */
const readAt = (reads: Read[], t: number) => [...reads].filter((r) => r.read_at <= t).sort((a, b) => b.read_at - a.read_at)[0] ?? null;

/* ------------------------------------------------------------------ *
 * 1. parasitic_drain: the point rule's 30 minutes are this park's
 * ------------------------------------------------------------------ */

/*
 * ⚠️ E52 (Chris, 2026-12-05): parasitic_drain is retired, so evaluateAlerts raises it on none of these inputs. The
 * E45 gate these tests pin lives on in the kept, unused parasitic.ts pointRuleSeverity and alertInputs.pointRuleQuietS,
 * so the old-gate / new-gate comparisons now run on those pure functions; each test also pins that the alert itself
 * is never raised.
 */
const pointRule = (amps: number, flags: number, restedSeconds: number | null | undefined) =>
  pointRuleSeverity({ amps, atRest: (flags & TFlag.AT_REST) !== 0, restedSeconds: restedSeconds ?? 0, zeroed: true });
const raisesDrain = (c: AlertContext) => evaluateAlerts(c).some((a) => (a.kind as string) === 'parasitic_drain');

describe('E45 #1: the parasitic point rule is gated on the park\'s own quiet, never the legacy rest clock', () => {
  const C = FX.corolla_park_2026_11_17;
  const reads: Read[] = C.estimator_reads;
  const samples: Row[] = C.samples;
  const ups: number[] = C.link_events.filter((e: { event: string }) => e.event === 'up').map((e: { epoch_s: number }) => e.epoch_s);
  const linkUpBefore = (t: number) => Math.max(...ups.filter((u) => u <= t));

  test('the alert as raised: 199 mA at 00:25:26Z, legacy clock 43,200 s, board park clock 235 s (read 14 s before, this connection)', () => {
    expect(C.alert.severity).toBe('critical');
    expect(C.alert.body).toMatch(/^199 mA with everything off\./);
    const at = C.alert.created_at;
    const read = readAt(reads, at)!;
    expect([read.read_at, read.park_open, read.park_seconds, read.park_rest_seconds]).toEqual([1794875112, true, 268, 235]);
    expect(linkUpBefore(at)).toBe(1794875089);
    expect(read.read_at).toBeGreaterThanOrEqual(linkUpBefore(at));
    const t = telem({ volts: 12.785, amps: -0.199, temp_c: 29.4 }, TFlag.AT_REST, at);
    // The OLD gate: the legacy clock (a connect seed's 12 h rest) - the false critical, reproduced.
    expect(pointRuleSeverity({ amps: -0.199, atRest: true, restedSeconds: C.legacy_rested_seconds, zeroed: true })).toBe('critical');
    // The NEW gate: a quiet frame (under 0.5 A); no busy frame on this link yet, so the board's park clock from this
    // connection (235 s) or this phone's own quiet since the link came up (37 s at most) - nothing.
    const parkQuietS = pointRuleQuietS({ read, nowS: at, linkUpAtS: linkUpBefore(at), phoneQuietS: at - linkUpBefore(at), lastBusyAtS: null, amps: -0.199 });
    expect(parkQuietS).toBe(235);
    const c = ctx({ vehicleName: 'Silverback Corolla', telemetry: t, socState: legacySoc(C.legacy_rested_seconds), zeroed: true, parkQuietS });
    expect(kindsOf(c) as string[]).not.toContain('parasitic_drain');
  });

  /** One replay step: phone quiet and the last busy frame since this link came up, from the logged rows. */
  const busyOf = (r: Row) => !(Math.abs(r.amps) < 0.5 && r.volts < 13.2);

  test('replayed frame by frame over every connection of the park (00:20-00:37Z): the old gate raises, the new one never does', () => {
    let oldRaises = 0;
    let newRaises = 0;
    for (const r of samples) {
      const t = r.epoch_s;
      const flags = r.volts >= 13.2 ? TFlag.ENGINE_RUNNING | TFlag.CHARGING : parkedFlags(r);
      if (!ups.some((u) => u <= t)) continue;
      const up = linkUpBefore(t);
      const busy = samples.filter((x) => x.epoch_s >= up && x.epoch_s <= t && busyOf(x)).map((x) => x.epoch_s);
      const lastBusyAtS = busy.length ? Math.max(...busy) : null;
      const phoneQuietS = t - Math.max(up, lastBusyAtS ?? -Infinity);
      const parkQuietS = pointRuleQuietS({ read: readAt(reads, t), nowS: t, linkUpAtS: up, phoneQuietS, lastBusyAtS, amps: r.amps });
      const base = { telemetry: telem(r, flags, t), zeroed: true, now: t };
      if (pointRule(r.amps, flags, C.legacy_rested_seconds)) oldRaises++;
      if (pointRule(r.amps, flags, parkQuietS)) newRaises++;
      expect(raisesDrain(ctx({ ...base, socState: legacySoc(C.legacy_rested_seconds), parkQuietS: C.legacy_rested_seconds }))).toBe(false);
      expect(parkQuietS == null || parkQuietS < MIN_QUIESCENT_S).toBe(true);
    }
    expect(oldRaises).toBeGreaterThan(0);
    expect(newRaises).toBe(0);
  });

  test('the Camry, 2026-11-18 00:00Z park: -0.2..-0.4 A for 15 min after key-off - the old gate (seed rest 3,900 s) raises, the new one does not', () => {
    const K = FX.camry_park_2026_11_18;
    const kreads: Read[] = K.estimator_reads;
    const ks: Row[] = K.samples;
    let oldRaises = 0;
    let newRaises = 0;
    for (const r of ks) {
      const t = r.epoch_s;
      if (t < K.link_up_at || r.volts >= 13.2) continue;
      const busy = ks.filter((x) => x.epoch_s >= K.link_up_at && x.epoch_s <= t && busyOf(x)).map((x) => x.epoch_s);
      const lastBusyAtS = busy.length ? Math.max(...busy) : null;
      const parkQuietS = pointRuleQuietS({ read: readAt(kreads, t), nowS: t, linkUpAtS: K.link_up_at,
        phoneQuietS: t - Math.max(K.link_up_at, lastBusyAtS ?? -Infinity), lastBusyAtS, amps: r.amps });
      // cfae's real zero is FORCED (the point rule is closed there today); zeroed: true pins the clock gate itself.
      const base = { telemetry: telem(r, parkedFlags(r), t), zeroed: true, now: t, socState: legacySoc(3900) };
      if (pointRuleSeverity({ amps: r.amps, atRest: true, restedSeconds: 3900, zeroed: true })) oldRaises++;
      if (pointRule(r.amps, parkedFlags(r), parkQuietS)) newRaises++;
      expect(raisesDrain(ctx({ ...base, parkQuietS }))).toBe(false);
    }
    expect(oldRaises).toBeGreaterThan(0);
    expect(newRaises).toBe(0);
  });

  test('review B1: the Corolla\'s real overnight connection (2026-11-15, 221 passes) - module wakes on a long park raise nothing critical', () => {
    const W = require('./fixtures/e45CorollaWakes_2026-11-15.json');
    const ws: Row[] = W.samples;
    const wreads: Read[] = W.estimator_reads;
    const wups: number[] = W.link_ups;
    let firstHeadCriticals = 0;
    let criticals = 0;
    const raisedOn: number[] = [];
    for (const rd of wreads) {
      const t = rd.read_at;
      const up = Math.max(...wups.filter((u) => u <= t));
      const upTo = ws.filter((x) => x.epoch_s <= t);
      const row = upTo[upTo.length - 1];
      const busy = upTo.filter((x) => x.epoch_s >= up && busyOf(x)).map((x) => x.epoch_s);
      const lastBusyAtS = busy.length ? Math.max(...busy) : null;
      const phoneQuietS = t - Math.max(up, lastBusyAtS ?? -Infinity);
      const flags = row.volts >= 13.2 ? TFlag.ENGINE_RUNNING | TFlag.CHARGING : parkedFlags(row);
      const base = { telemetry: telem(row, flags, t), zeroed: true, now: t };
      // The first A4 head's gate: max(board park clock, phone quiet), any frame.
      const read = { ...rd, park_rest_as: null, park_rest_net: true } as never;
      const park = openParkOf(read, t);
      const firstHead = park && rd.read_at >= up ? Math.max(rd.park_rest_seconds, phoneQuietS) : phoneQuietS;
      if (pointRule(row.amps, flags, firstHead) === 'critical') firstHeadCriticals++;
      const q = pointRuleQuietS({ read, nowS: t, linkUpAtS: up, phoneQuietS, lastBusyAtS, amps: row.amps });
      const sev = pointRule(row.amps, flags, q);
      if (sev === 'critical') criticals++;
      if (sev) raisedOn.push(row.amps);
      expect(raisesDrain(ctx({ ...base, parkQuietS: firstHead }))).toBe(false);
    }
    expect(wreads).toHaveLength(221);
    expect(firstHeadCriticals).toBeGreaterThan(0);
    expect(criticals).toBe(0);
    // What remains is the log's 0.1 A quantisation on an undisturbed park (live telemetry reads the real ~20 mA):
    // never a wake, never over 0.1 A.
    expect(raisedOn.every((x) => Math.abs(x) <= 0.1)).toBe(true);
  });

  test('a park the board counted 30 min quiet with this phone seeing every frame quiet passes the gate; so does 30 min of this phone\'s own quiet (E52: the alert is not raised)', () => {
    const K = FX.camry_park_2026_11_18;
    const last: Read = K.estimator_reads[K.estimator_reads.length - 1];
    const settled = { ...last, read_at: last.read_at + 1200, park_seconds: 1900, park_rest_seconds: 1800 };
    const now = settled.read_at + 60;
    const t = telem({ volts: 12.76, amps: -0.2 }, TFlag.AT_REST, now);
    // The link came up 30 s ago, mid-park, and every frame since has been quiet: the board's count stands.
    const q = pointRuleQuietS({ read: { ...settled, read_at: now - 10 }, nowS: now, linkUpAtS: now - 30, phoneQuietS: 30, lastBusyAtS: null, amps: -0.2 });
    expect(q).toBe(1800);
    expect(pointRule(-0.2, TFlag.AT_REST, q)).toBe('critical');
    expect(one(ctx({ telemetry: t, zeroed: true, now, parkQuietS: q }), 'parasitic_drain')).toBeUndefined();
    const phoneOnly = pointRuleQuietS({ read: null, nowS: now, linkUpAtS: null, phoneQuietS: 1800, lastBusyAtS: null, amps: -0.2 });
    expect(pointRule(-0.2, TFlag.AT_REST, phoneOnly)).toBe('critical');
    expect(one(ctx({ telemetry: t, zeroed: true, now, parkQuietS: phoneOnly }), 'parasitic_drain')).toBeUndefined();
  });

  test('pointRuleQuietS: a quiet frame only; the board\'s clock only while this link has seen no busy frame; else the phone\'s quiet', () => {
    const r: Read = { read_at: 1000, park_seconds: 4000, park_rest_seconds: 3600, park_rest_as: -50, park_open: true, park_rest_net: true };
    const q = (over: Partial<Parameters<typeof pointRuleQuietS>[0]>) =>
      pointRuleQuietS({ read: r, nowS: 1100, linkUpAtS: 900, phoneQuietS: 10, lastBusyAtS: null, amps: -0.02, ...over });
    expect(q({})).toBe(3600);
    // A wake (0.5 A or more) gets no settle gate at all, whatever the clocks say.
    expect(q({ amps: -0.8 })).toBeNull();
    expect(q({ amps: 0.5 })).toBeNull();
    expect(q({ amps: null })).toBeNull();
    // A busy frame this phone saw on this link: the board's cumulative count no longer speaks; the phone's quiet does.
    expect(q({ lastBusyAtS: 1050, phoneQuietS: 50 })).toBe(50);
    // A busy frame before this link came up is not this link's.
    expect(q({ lastBusyAtS: 800 })).toBe(3600);
    // A read from an earlier connection: a drive this phone never saw may have closed that park.
    expect(q({ linkUpAtS: 1001 })).toBe(10);
    // No link time, a closed park, a stale read: the board's clock is not used.
    expect(q({ linkUpAtS: null, phoneQuietS: null })).toBeNull();
    expect(q({ read: { ...r, park_open: false }, phoneQuietS: null })).toBeNull();
    expect(openParkOf(r, 1000 + PARK_READ_FRESH_S + 1)).toBeNull();
    expect(q({ nowS: 1000 + PARK_READ_FRESH_S + 1, phoneQuietS: 5 })).toBe(5);
    expect(q({ phoneQuietS: 5000 })).toBe(5000);
  });
});

/* ------------------------------------------------------------------ *
 * 2. alternator_fault: a key-on engine stop is not a dead alternator
 * ------------------------------------------------------------------ */

describe('E45 #2: alternator_fault waits SUSTAIN_ALTERNATOR_FAULT_S, past a key-on stop and the firmware\'s 120 s hold', () => {
  const A = FX.camry_alternator_2026_11_09;
  const rows: Row[] = A.samples;
  /** The board's classifier on these rows (CarState.h): charging >= 13.2 V; after the engine ran, under 13.0 V with
   *  over 2 A out -> RunningNotCharging (ENGINE_RUNNING alone); under 2 A -> parked (AT_REST). Before the crank: parked. */
  const flagsOf = (r: Row, ran: boolean) => (r.volts >= 13.2 ? TFlag.ENGINE_RUNNING | TFlag.CHARGING
    : ran && r.volts < 13.0 && Math.abs(r.amps) > 2 ? TFlag.ENGINE_RUNNING : Math.abs(r.amps) < 2 ? TFlag.AT_REST : 0);

  /** Hold each logged frame until the next one and run the sustain clock every second, as live telemetry would. */
  function replay(sustainS: number, frames: { t: number; r: Row; flags: number }[]): number[] {
    let first: Partial<Record<string, number>> = {};
    const raisedAt: number[] = [];
    for (let i = 0; i < frames.length - 1; i++) {
      for (let t = frames[i].t; t < frames[i + 1].t; t++) {
        const c = ctx({ telemetry: telem(frames[i].r, frames[i].flags, t), now: t });
        first = updateFirstSeen(first as never, sustainObservations(c), t);
        const f = first.alternator_fault;
        const fired = f != null && t - f >= sustainS;
        if (fired) raisedAt.push(t);
        // At the shipped sustain, evaluateAlerts itself agrees with the clock.
        if (sustainS === SUSTAIN_ALTERNATOR_FAULT_S) {
          expect(evaluateAlerts({ ...c, firstSeen: first as never }).some((a) => a.kind === 'alternator_fault')).toBe(fired);
        }
      }
    }
    return raisedAt;
  }
  const frames = (() => {
    let ran = false;
    return rows.map((r) => { if (r.volts >= 13.2) ran = true; return { t: r.epoch_s, r, flags: flagsOf(r, ran) }; });
  })();

  /** The key-on stop on the 10 s log: the fault frames, and the non-fault frames either side that bound it. */
  const fault = frames.filter((f) => f.flags === TFlag.ENGINE_RUNNING).map((f) => f.t);
  const before = frames.filter((f) => f.t < fault[0]).pop()!;
  const after = frames.find((f) => f.t > fault[fault.length - 1])!;

  test('the alert as raised (critical, "12.42 V and 9 A out"); on the log the key-on stop lasted 41-62 s', () => {
    expect([A.alert.kind, A.alert.severity]).toEqual(['alternator_fault', 'critical']);
    expect(A.alert.body).toMatch(/12\.42 V and 9 A out of the battery/);
    expect([fault[0], fault[fault.length - 1]]).toEqual([1794185727, 1794185768]);
    // Bounded by a key-on frame at 13.17 V (00:55:18) and the first key-off frame (00:56:20).
    expect([before.flags, after.flags]).toEqual([0, TFlag.AT_REST]);
    expect([fault[fault.length - 1] - fault[0], after.t - before.t]).toEqual([41, 62]);
  });

  test('the old 60 s sustain could raise on it (and did, in the field); the new 5 min sustain cannot', () => {
    const longest = after.t - before.t;
    expect(longest).toBeGreaterThanOrEqual(60);
    const stop = frames.find((f) => f.t === fault[0])!;
    const at = (heldS: number) => kindsOf(ctx({ telemetry: telem(stop.r, TFlag.ENGINE_RUNNING, stop.t + heldS), now: stop.t + heldS, firstSeen: { alternator_fault: stop.t } }));
    expect(at(longest)).not.toContain('alternator_fault');
    expect(SUSTAIN_ALTERNATOR_FAULT_S).toBe(300);
    expect(SUSTAIN_ALTERNATOR_FAULT_S).toBeGreaterThan(Math.max(longest, 120));
    // Frame by frame, each logged frame held until the next: never.
    expect(replay(SUSTAIN_ALTERNATOR_FAULT_S, frames)).toEqual([]);
  });

  test('a car really running on its battery still raises it: the same frames held 20 min (synthetic extension) - WARN without motion, CRITICAL with', () => {
    const stop = frames.find((f) => f.flags === TFlag.ENGINE_RUNNING)!;
    const held = [
      ...frames.filter((f) => f.t < stop.t),
      ...Array.from({ length: 120 }, (_, i) => ({ t: stop.t + i * 10, r: { ...stop.r, volts: stop.r.volts - i * 0.002 }, flags: TFlag.ENGINE_RUNNING })),
      { t: stop.t + 1200, r: stop.r, flags: TFlag.ENGINE_RUNNING },
    ];
    const raised = replay(SUSTAIN_ALTERNATOR_FAULT_S, held);
    expect(raised.length).toBeGreaterThan(0);
    expect(raised[0] - stop.t).toBe(SUSTAIN_ALTERNATOR_FAULT_S);
    const at = (over: Partial<AlertContext>) => one(ctx({ telemetry: telem(stop.r, TFlag.ENGINE_RUNNING, raised[0]), now: raised[0], firstSeen: { alternator_fault: stop.t }, ...over }), 'alternator_fault')!;
    // Review S3: the board cannot tell this from a key left on with the engine off (or lights left on after a drive),
    // which holds RunningNotCharging just as long. Without the car seen moving: a WARN that says so.
    for (const moving of [undefined, null, false]) {
      const w = at({ movingDuringFault: moving });
      expect([w.severity, w.title]).toEqual(['warn', 'Car: battery discharging with the ignition on']);
      expect(w.body).toMatch(/The engine may be off with the key on, or the alternator is not charging - this monitor cannot tell which\./);
    }
    const c = at({ movingDuringFault: true });
    expect([c.severity, c.title]).toEqual(['critical', 'Car: the alternator is not charging']);
    expect(c.body).toMatch(/^The car is moving but the battery is not being charged: 12\.70 V and 11 A out of the battery\./);
  });

  test('movingDuring: at least two fixes at driving speed inside the window; no speed says nothing', () => {
    const f = (epoch_s: number, speed_mps: number | null) => ({ epoch_s, speed_mps });
    expect(MOVING_MIN_FIXES).toBe(2);
    expect(movingDuring([f(100, 9), f(110, 12)], 90, 200)).toBe(true);
    expect(movingDuring([f(100, 9)], 90, 200)).toBe(false);
    expect(movingDuring([f(100, 2), f(110, 3), f(120, null)], 90, 200)).toBe(false);
    expect(movingDuring([f(50, 9), f(60, 12)], 90, 200)).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 * 3. temperature_extreme: the board's own temperature
 * ------------------------------------------------------------------ */

describe('E45 #3: temperature_extreme names the board, and an engine bay only for a board known to be on a car', () => {
  const [corolla, bench] = FX.temperature_alerts;

  test('both real alerts said "engine bay" and "air temperature"', () => {
    for (const a of [corolla, bench]) expect(a.body).toMatch(/in the engine bay\. This is air temperature/);
    expect(bench.device_id).toBe(FX.bench_board.device_id);
  });

  test('the Corolla (cranks on its battery): board temperature, engine bay allowed; the chamber board: neither', () => {
    const c = one(ctx({ vehicleName: 'Silverback Corolla', telemetry: telem({ volts: 12.6, amps: 0, temp_c: 55.19 }, TFlag.AT_REST, corolla.created_at), onCar: boardOnCar(30, [], '1c8f5733ce4a', corolla.created_at) }), 'temperature_extreme')!;
    expect(c.title).toBe('Silverback Corolla: monitor board running hot');
    expect(c.body).toMatch(/^The monitor's board reads 55 °C\. This is the board's own temperature/);
    expect(c.body).toMatch(/In an engine bay, heat soak after a drive is normal\./);
    expect(c.body).not.toMatch(/air temperature/);
    const b = one(ctx({ vehicleName: 'Bat test', telemetry: telem({ volts: 12.0, amps: 0, temp_c: 58.2 }, TFlag.AT_REST, bench.created_at), onCar: boardOnCar(FX.bench_board.crank_events_in_cloud, [], FX.bench_board.device_id, bench.created_at) }), 'temperature_extreme')!;
    expect(b.body).not.toMatch(/engine bay|air temperature/i);
    expect(b.severity).toBe('warn');
  });

  test('boardOnCar: an engine start on this battery and no open BENCH annotation', () => {
    const ann = (from_s: number, to_s: number | null, over: Partial<DqAnnotation> = {}) => ({
      id: 'x', device_id: 'd', kind: 'BENCH', from_s, to_s, source: 'analysis', detector: null, detector_version: null,
      params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0, ...over,
    }) as DqAnnotation;
    expect(boardOnCar(0, [], 'd', 100)).toBe(false);
    expect(boardOnCar(3, [], 'd', 100)).toBe(true);
    expect(boardOnCar(3, [ann(50, null)], 'd', 100)).toBe(false);
    expect(boardOnCar(3, [ann(50, 90)], 'd', 100)).toBe(true);
    expect(boardOnCar(3, [ann(50, null, { retracted_at: 60 })], 'd', 100)).toBe(true);
    expect(boardOnCar(3, [ann(50, null, { device_id: 'other' })], 'd', 100)).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 * 4. AGM: the charging advisory, the method label, the hint, the seed
 * ------------------------------------------------------------------ */

describe('E45 #4a: the AGM charging advisory (info) on the Corolla\'s real rests and charging hours', () => {
  const AG = FX.corolla_agm;
  const CM = FX.camry_charging;
  const ev = (src: typeof AG, over: Partial<{ installedAt: number | null }> = {}) => agmChargingEvidence({
    ocv: src.ocv_readings, hours: src.charging_hours, nowS: src.now, installedAt: over.installedAt ?? src.battery.installed_at,
  })!;
  const pcts = (e: { rests: { pct: number }[] }) => e.rests.map((x) => Math.round(x.pct * 10) / 10);
  /** A sixth day later: one more rest at the same charge, the evidence a further week of parking would add (synthetic). */
  const plusWeek = (e: ReturnType<typeof ev>) => ({ ...e, rests: [...e.rests, { atS: Math.max(...e.rests.map((x) => x.atS)) + 2 * 86400, pct: 67 }] });

  test('the evidence: 4 readings after 12 h parked at 66.5-71.5 % (AGM table) over 5.2 days; 9 charging hours at 30 °C or cooler, the highest 14.094 V', () => {
    const e = ev(AG);
    expect(pcts(e)).toEqual([68.5, 71.5, 69.1, 66.5]);
    const span = (Math.max(...e.rests.map((x) => x.atS)) - Math.min(...e.rests.map((x) => x.atS))) / 86400;
    expect(span).toBeCloseTo(5.2, 1);
    // 29 hours regulating, 20 of them with the board over 30 °C (a hot bay compensates down): only the 9 cool ones count.
    expect(AG.charging_hours.filter((h: ChargingHour) => (h.v_max ?? 0) >= 13.6)).toHaveLength(29);
    expect(e.coolChargingMaxV).toHaveLength(9);
    expect(Math.max(...e.coolChargingMaxV)).toBe(14.094);
  });

  test('review S2a: not yet on the real rows (4 rests over 5.2 days is too thin); with rests spanning 7 days, ONE info advisory in plain words', () => {
    const e = ev(AG);
    const c = ctx({ vehicleName: 'Silverback Corolla', chemistry: Chemistry.AGM, agmCharging: e, now: AG.now });
    expect(evaluateAlerts(c)).toEqual([]);
    const out = evaluateAlerts({ ...c, agmCharging: plusWeek(e) });
    expect(out.map((a) => [a.kind, a.severity])).toEqual([['agm_undercharge', 'info']]);
    expect(out[0].title).toBe('Silverback Corolla: AGM battery not reaching full charge');
    expect(out[0].body).toBe('All 5 readings taken after 12 hours or more parked in the last 30 days put this AGM battery under 80 % charge, '
      + 'and in 9 hours of driving with the monitor at 30 °C or cooler the charging voltage never went above 14.09 V. An AGM battery is '
      + 'normally charged at 14.2 V or more at that temperature, so it is probably not reaching full charge: the car\'s charging voltage '
      + 'looks low for an AGM. A full charge on a smart charger in AGM mode, then a day parked, will tell.');
    // Five rests in a shorter span also count.
    const five = { ...e, rests: [...e.rests, { atS: e.rests[0].atS + 3600, pct: 70 }] };
    expect(kindsOf({ ...c, agmCharging: five })).toEqual(['agm_undercharge']);
    expect(evaluateAlerts({ ...c, agmCharging: null })).toEqual([]);
  });

  test('never on the flooded Camry; never on an AGM whose car charges at 14.2 V or more when cool (the Camry\'s hours)', () => {
    const camry = ev(CM);
    expect(Math.max(...camry.coolChargingMaxV)).toBeGreaterThanOrEqual(14.2);
    const agm = plusWeek(ev(AG));
    expect(kindsOf(ctx({ chemistry: Chemistry.Flooded, agmCharging: agm }))).not.toContain('agm_undercharge');
    expect(kindsOf(ctx({ chemistry: CM.battery.chemistry, agmCharging: camry }))).not.toContain('agm_undercharge');
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: { rests: agm.rests, coolChargingMaxV: camry.coolChargingMaxV } }))).not.toContain('agm_undercharge');
    for (const chem of [Chemistry.EFB, Chemistry.Gel, null, undefined]) {
      expect(kindsOf(ctx({ chemistry: chem, agmCharging: agm }))).not.toContain('agm_undercharge');
    }
  });

  test('review S2b: a hot hour at a low voltage is not evidence (a correct AGM regulator compensates down in a hot bay)', () => {
    const hours: ChargingHour[] = [0, 1, 2, 3].map((i) => ({ hour_s: AG.now - (i + 1) * 3600, v_max: 13.95, temp_c: 48 }));
    const e = agmChargingEvidence({ ocv: AG.ocv_readings, hours, nowS: AG.now, installedAt: AG.battery.installed_at })!;
    expect(e.coolChargingMaxV).toEqual([]);
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: { ...plusWeek(e) } }))).toEqual([]);
    // An hour with no temperature says nothing either.
    expect(agmChargingEvidence({ ocv: [], hours: [{ hour_s: AG.now - 3600, v_max: 13.9, temp_c: null }], nowS: AG.now, installedAt: null })).toBeNull();
  });

  test('thin evidence, one full rest, or readings from before the battery was fitted: nothing', () => {
    const e = plusWeek(ev(AG));
    expect(AGM_ADVISORY).toEqual({ fullPct: 80, chargeV: 14.2, coolMaxC: 30, minRests: 3, minRestSpanDays: 7, manyRests: 5, minChargingHours: 3, windowDays: 30 });
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: { ...e, rests: e.rests.slice(0, 2) } }))).toEqual([]);
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: { ...e, coolChargingMaxV: e.coolChargingMaxV.slice(0, 2) } }))).toEqual([]);
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: { ...e, rests: [...e.rests, { atS: AG.now, pct: 80 }] } }))).toEqual([]);
    // Fitted after the readings (a battery swap): its own rests only.
    const swapped = ev(AG, { installedAt: 1794943244 });
    expect(swapped.rests).toEqual([]);
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: swapped }))).toEqual([]);
  });

  test('review S2d: chargingHoursCached reads the whole window once, then only the last AGM_RESCAN_S each pass', async () => {
    const cache = new Map<string, { hours: Map<number, ChargingHour>; closedTo: number }>();
    const calls: [number, number][] = [];
    const read = async (a: number, b: number) => {
      calls.push([a, b]);
      return (AG.charging_hours as ChargingHour[]).filter((h) => h.hour_s >= Math.floor(a / 3600) * 3600 && h.hour_s <= b);
    };
    const from = AG.now - 30 * 86400;
    const first = await chargingHoursCached(cache, 'd', from, AG.now, read);
    const second = await chargingHoursCached(cache, 'd', from, AG.now + 120, read);
    expect(second).toEqual(first);
    expect(first).toHaveLength(AG.charging_hours.length);
    expect(calls[0][0]).toBe(from);
    expect(calls[1][0]).toBeGreaterThanOrEqual(AG.now + 120 - AGM_RESCAN_S - 3600);
  });
});

describe('E45 #4b-d: the AGM method label, the per-chemistry hint, and a seed no more optimistic than the board\'s', () => {
  test('soc_method names the chemistry\'s own table; \'bci-v1\' is the flooded one; none reads as a phone row', () => {
    // The Corolla's real AGM rows were written 'bci-v1' (the flooded table's name) - their soc is the AGM table's:
    // 12.4991 V at 25.5 °C is 66.5 % on AGM and ~83 % on flooded.
    const rows = FX.corolla_agm.ocv_readings as { soc_method: string; soc: number }[];
    expect([...new Set(rows.map((r) => r.soc_method))]).toEqual(['bci-v1']);
    expect(rows[rows.length - 1].soc).toBeCloseTo(0.6652, 4);
    expect(OCV_SOC_METHOD).toEqual({ [Chemistry.Flooded]: 'bci-v1', [Chemistry.AGM]: 'agm-v1', [Chemistry.EFB]: 'efb-v1', [Chemistry.Gel]: 'gel-v1' });
    expect(ocvSocMethod(Chemistry.AGM)).toBe('agm-v1');
    expect(() => ocvSocMethod(7 as Chemistry)).toThrow(RangeError);
    for (const m of Object.values(OCV_SOC_METHOD)) expect(isPhoneSocMethod(m)).toBe(false);
  });

  test('the vehicle screen\'s hint: flooded ~7.6 mV, AGM 10.5 mV per 1 %, from the tables', () => {
    expect(ocvMvPerPct(Chemistry.Flooded)).toBeCloseTo(7.6, 6);
    expect(ocvMvPerPct(Chemistry.AGM)).toBeCloseTo(10.5, 6);
    expect(ocvMvPerPct(Chemistry.EFB)).toBeCloseTo(7.6, 6);
    expect(ocvMvPerPct(Chemistry.Gel)).toBeCloseTo(10.8, 6);
    expect(ocvSlopeHint(Chemistry.Flooded)).toBe('the flooded curve runs about 7.6 mV per 1% charge');
    expect(ocvSlopeHint(Chemistry.AGM)).toBe('the AGM curve runs about 10.5 mV per 1% charge');
    expect(ocvSlopeHint(null)).toBe('how many mV make 1% charge depends on the battery\'s chemistry, which is not known here');
    expect(Object.keys(OCV_TABLE)).toHaveLength(Object.keys(CHEMISTRY_LABEL).length);
  });

  test('AGM charge efficiency 0.80 (was 0.95): at or under the board\'s seed in every band above -10 °C', () => {
    // firmware src/Soc.h Gains::chg, by tempBand: <= -10 °C 0.70, <= 10 °C 0.80, <= 32 °C 0.90, above 0.88.
    const BOARD_SEED = { minus10to10: 0.80, to32: 0.90, above32: 0.88 };
    expect(CHARGE_EFFICIENCY[Chemistry.AGM]).toBe(0.80);
    for (const seed of Object.values(BOARD_SEED)) expect(CHARGE_EFFICIENCY[Chemistry.AGM]).toBeLessThanOrEqual(seed);
    expect(chargeAcceptance(0.5, Chemistry.AGM)).toBe(0.80);
    expect(chargeAcceptance(1.0, Chemistry.AGM)).toBeCloseTo(0.40, 12);
    expect(CHARGE_EFFICIENCY[Chemistry.Flooded]).toBe(0.85);
  });
});

/* ------------------------------------------------------------------ *
 * 6. A new battery graded on its rating
 * ------------------------------------------------------------------ */

describe('E45 #6: a new battery\'s rated-basis health alert says to check the rating, at the same severity', () => {
  const N = FX.camry_new_battery_soh_watch;
  /** The Camry's figure on 2026-11-17 21:57Z: no rested-start headline yet, today's rule at 67.4 % on the rating. */
  const sohOf = (legacyBasis: string | undefined, over: Partial<SohResult> = {}) => ({
    soh: NaN, sohByArrhenius: null, confidence: 0, resistance: 0.0047, estimatedCca: null, basis: 'insufficient-data', band: 'unknown',
    factors: [], cranksSeen: 6, cranksUsable: 4, monthsRemaining: null,
    legacy: { soh: N.legacy_soh, band: 'watch', confidence: 0.5, n: 4, ...(legacyBasis ? { basis: legacyBasis } : {}) }, ...over,
  } as unknown as SohResult);

  test('the alert as raised told the owner of a 27-hour-old battery to plan a replacement', () => {
    expect(N.alert.body).toMatch(/plan a replacement\.$/);
    expect((N.alert.created_at - N.battery.installed_at) / 3600).toBeCloseTo(27.0, 0);
  });

  /** The Camry's real battery history: the old battery came out 35 s after the new one's install stamp - a replacement. */
  const replaced = isReplacementInstall(N.battery.installed_at, N.vehicle_batteries, N.battery.id);
  const newCtx = (over: Partial<AlertContext>) => ctx({ installedAt: N.battery.installed_at, now: N.alert.created_at,
    replacedRecently: replaced, ratedCca: N.battery.rated_cca, chemistry: N.battery.chemistry, ...over });

  test('isReplacementInstall: a predecessor removed within 7 days of the install, either side; never the battery itself', () => {
    expect(replaced).toBe(true);
    expect(isReplacementInstall(N.battery.installed_at, N.vehicle_batteries.filter((b: { id: string }) => b.id === N.battery.id), N.battery.id)).toBe(false);
    expect(isReplacementInstall(1000, [{ removed_at: 1000 + 7 * 86400 }])).toBe(true);
    expect(isReplacementInstall(1000, [{ removed_at: 1000 - 7 * 86400 - 1 }])).toBe(false);
    expect(isReplacementInstall(null, [{ removed_at: 1000 }])).toBe(false);
    // The Corolla: its only battery, owner-fitted - a first setup.
    const F = FX.corolla_first_setup.vehicle_batteries;
    expect(isReplacementInstall(F[0].installed_at, F, F[0].id)).toBe(false);
  });

  test('re-run: still soh_watch, still warn - but "check the CCA rating on the label", never "plan a replacement"', () => {
    const a = one(newCtx({ vehicleName: 'Luke v2.2', soh: sohOf('rated') }), 'soh_watch')!;
    expect(a.severity).toBe('warn');
    expect(a.title).toBe('Luke v2.2: new battery reads weaker than its rating');
    expect(a.body).toMatch(/^The newest measurement-grade starts, rested or not, put the battery's health below the watch line \(75 %\)/);
    expect(a.body).toMatch(/This battery was fitted 1 day ago, replacing the previous one/);
    // The reference as computed (expectedNewResistance(640, flooded) = 2.268 / 640 ohm), never a restated constant.
    expect(a.body).toMatch(/the resistance its CCA rating implies \(3\.54 mΩ for the 640 CCA entered\)/);
    expect(a.body).toMatch(/rated reference disagrees with this battery's measurement: check the CCA rating printed on the label/);
    expect(a.body).not.toMatch(/plan a replacement/);
  });

  test('keyed off the RAISING figure\'s basis and the fit date: a baseline, an assumed rating, an old battery keep the old words', () => {
    const at = (soh: SohResult, installedAt: number | null, over: Partial<AlertContext> = {}) => one(newCtx({ soh, installedAt, ...over }), 'soh_watch')!;
    // Review S1: a recent install date with NO predecessor (a first setup: the picker defaults to today) keeps the words.
    expect(at(sohOf('rated'), N.battery.installed_at, { replacedRecently: false }).body).toMatch(/plan a replacement\.$/);
    expect(at(sohOf('rated'), N.battery.installed_at, { replacedRecently: null }).body).toMatch(/plan a replacement\.$/);
    expect(at(sohOf('baseline'), N.battery.installed_at).body).toMatch(/plan a replacement\.$/);
    expect(at(sohOf(undefined), N.battery.installed_at).body).toMatch(/plan a replacement\.$/);
    expect(at(sohOf('rated'), N.alert.created_at - (NEW_BATTERY_DAYS + 1) * 86400).body).toMatch(/plan a replacement\.$/);
    expect(at(sohOf('rated'), null).body).toMatch(/plan a replacement\.$/);
    // The qualified rule: the headline's own basis.
    const q = { soh: 0.674, confidence: 0.9, band: 'watch', basis: 'rated', legacy: { soh: null, band: 'unknown', confidence: 0, n: 0 } } as unknown as SohResult;
    expect(at(q, N.battery.installed_at).title).toBe('Car: new battery reads weaker than its rating');
    expect(at({ ...q, basis: 'baseline' } as SohResult, N.battery.installed_at).title).toBe('Car: battery is weakening');
  });

  test('soh_replace on a new battery: still critical, no replacement verdict', () => {
    const r = one(newCtx({ soh: sohOf('rated', { legacy: { soh: 0.3, band: 'replace', confidence: 0.6, n: 5, basis: 'rated' } } as Partial<SohResult>) }), 'soh_replace')!;
    expect(r.severity).toBe('critical');
    expect(r.title).toBe('Car: new battery reads far weaker than its rating');
    expect(r.body).not.toMatch(/stranded|plan a replacement/);
    expect(r.body).toMatch(/If the label matches, have the battery load-tested\.$/);
    // A first setup on an old weak battery keeps the replacement verdict and the stranded sentence.
    const first = one(newCtx({ replacedRecently: false, soh: sohOf('rated', { legacy: { soh: 0.3, band: 'replace', confidence: 0.6, n: 5, basis: 'rated' } } as Partial<SohResult>) }), 'soh_replace')!;
    expect(first.title).toBe('Car: replace the battery');
    expect(first.body).toMatch(/stranded/);
  });
});
