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
import { agmChargingEvidence, boardOnCar, openParkOf, pointRuleQuietS, PARK_READ_FRESH_S } from '../src/domain/alertInputs';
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
    // The NEW gate: the board's park clock from this connection (235 s) or this phone's own quiet since the link came
    // up (37 s at most) - nothing.
    const parkQuietS = pointRuleQuietS({ read, nowS: at, linkUpAtS: linkUpBefore(at), phoneQuietS: at - linkUpBefore(at) });
    expect(parkQuietS).toBe(235);
    const c = ctx({ vehicleName: 'Silverback Corolla', telemetry: t, socState: legacySoc(C.legacy_rested_seconds), zeroed: true, parkQuietS });
    expect(kindsOf(c)).not.toContain('parasitic_drain');
  });

  test('replayed frame by frame over every connection of the park (00:20-00:37Z): the old gate raises, the new one never does', () => {
    let oldRaises = 0;
    let newRaises = 0;
    let lastBusy = -Infinity;
    for (const r of samples) {
      const t = r.epoch_s;
      if (!(Math.abs(r.amps) < 0.5 && r.volts < 13.2)) lastBusy = t;
      const flags = r.volts >= 13.2 ? TFlag.ENGINE_RUNNING | TFlag.CHARGING : parkedFlags(r);
      if (!ups.some((u) => u <= t)) continue;
      const up = linkUpBefore(t);
      const phoneQuietS = t - Math.max(up, lastBusy);
      const parkQuietS = pointRuleQuietS({ read: readAt(reads, t), nowS: t, linkUpAtS: up, phoneQuietS });
      const base = { telemetry: telem(r, flags, t), zeroed: true, now: t };
      if (evaluateAlerts(ctx({ ...base, socState: legacySoc(C.legacy_rested_seconds), parkQuietS: C.legacy_rested_seconds })).some((a) => a.kind === 'parasitic_drain')) oldRaises++;
      if (evaluateAlerts(ctx({ ...base, socState: legacySoc(C.legacy_rested_seconds), parkQuietS })).some((a) => a.kind === 'parasitic_drain')) newRaises++;
      expect(parkQuietS == null || parkQuietS < MIN_QUIESCENT_S).toBe(true);
    }
    expect(oldRaises).toBeGreaterThan(0);
    expect(newRaises).toBe(0);
  });

  test('the Camry, 2026-11-18 00:00Z park: -0.2..-0.4 A for 15 min after key-off - the old gate (seed rest 3,900 s) raises, the new one does not', () => {
    const K = FX.camry_park_2026_11_18;
    const kreads: Read[] = K.estimator_reads;
    let oldRaises = 0;
    let newRaises = 0;
    for (const r of K.samples as Row[]) {
      const t = r.epoch_s;
      if (t < K.link_up_at || r.volts >= 13.2) continue;
      const parkQuietS = pointRuleQuietS({ read: readAt(kreads, t), nowS: t, linkUpAtS: K.link_up_at, phoneQuietS: t - K.link_up_at });
      // cfae's real zero is FORCED (the point rule is closed there today); zeroed: true pins the clock gate itself.
      const base = { telemetry: telem(r, parkedFlags(r), t), zeroed: true, now: t, socState: legacySoc(3900) };
      if (pointRuleSeverity({ amps: r.amps, atRest: true, restedSeconds: 3900, zeroed: true })) oldRaises++;
      if (evaluateAlerts(ctx({ ...base, parkQuietS })).some((a) => a.kind === 'parasitic_drain')) newRaises++;
    }
    expect(oldRaises).toBeGreaterThan(0);
    expect(newRaises).toBe(0);
  });

  test('a park the board has counted 30 min quiet in THIS connection still raises; so does 30 min of this phone\'s own quiet', () => {
    const K = FX.camry_park_2026_11_18;
    const last: Read = K.estimator_reads[K.estimator_reads.length - 1];
    const settled = { ...last, read_at: last.read_at + 1200, park_seconds: 1900, park_rest_seconds: 1800 };
    const now = settled.read_at + 60;
    const t = telem({ volts: 12.76, amps: -0.2 }, TFlag.AT_REST, now);
    const q = pointRuleQuietS({ read: settled, nowS: now, linkUpAtS: K.link_up_at, phoneQuietS: 30 });
    expect(q).toBe(1800);
    expect(one(ctx({ telemetry: t, zeroed: true, now, parkQuietS: q }), 'parasitic_drain')?.severity).toBe('critical');
    const phoneOnly = pointRuleQuietS({ read: null, nowS: now, linkUpAtS: null, phoneQuietS: 1800 });
    expect(one(ctx({ telemetry: t, zeroed: true, now, parkQuietS: phoneOnly }), 'parasitic_drain')?.severity).toBe('critical');
  });

  test('pointRuleQuietS: only an OPEN, fresh read taken after this link came up; the larger of board and phone', () => {
    const r: Read = { read_at: 1000, park_seconds: 4000, park_rest_seconds: 3600, park_rest_as: -50, park_open: true, park_rest_net: true };
    expect(pointRuleQuietS({ read: r, nowS: 1100, linkUpAtS: 900, phoneQuietS: 10 })).toBe(3600);
    // A read from an earlier connection: a drive this phone never saw may have closed that park.
    expect(pointRuleQuietS({ read: r, nowS: 1100, linkUpAtS: 1001, phoneQuietS: 10 })).toBe(10);
    // No link time, a closed park, a stale read: the board's clock is not used.
    expect(pointRuleQuietS({ read: r, nowS: 1100, linkUpAtS: null, phoneQuietS: null })).toBeNull();
    expect(pointRuleQuietS({ read: { ...r, park_open: false }, nowS: 1100, linkUpAtS: 900, phoneQuietS: null })).toBeNull();
    expect(openParkOf(r, 1000 + PARK_READ_FRESH_S + 1)).toBeNull();
    expect(pointRuleQuietS({ read: r, nowS: 1000 + PARK_READ_FRESH_S + 1, linkUpAtS: 900, phoneQuietS: 5 })).toBe(5);
    expect(pointRuleQuietS({ read: r, nowS: 1100, linkUpAtS: 900, phoneQuietS: 5000 })).toBe(5000);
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

  test('a car really running on its battery still raises it: the same frames held 20 min (synthetic extension)', () => {
    const stop = frames.find((f) => f.flags === TFlag.ENGINE_RUNNING)!;
    const held = [
      ...frames.filter((f) => f.t < stop.t),
      ...Array.from({ length: 120 }, (_, i) => ({ t: stop.t + i * 10, r: { ...stop.r, volts: stop.r.volts - i * 0.002 }, flags: TFlag.ENGINE_RUNNING })),
      { t: stop.t + 1200, r: stop.r, flags: TFlag.ENGINE_RUNNING },
    ];
    const raised = replay(SUSTAIN_ALTERNATOR_FAULT_S, held);
    expect(raised.length).toBeGreaterThan(0);
    expect(raised[0] - stop.t).toBe(SUSTAIN_ALTERNATOR_FAULT_S);
    expect(one(ctx({ telemetry: telem(stop.r, TFlag.ENGINE_RUNNING, raised[0]), now: raised[0], firstSeen: { alternator_fault: stop.t } }), 'alternator_fault')?.severity).toBe('critical');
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
    ocv: src.ocv_readings, rollups: src.charging_hours, nowS: src.now, installedAt: over.installedAt ?? src.battery.installed_at,
  })!;

  test('the evidence: 4 readings after 12 h parked at 66.5-71.5 % (AGM table), 29 charging hours, the highest 14.094 V', () => {
    const e = ev(AG);
    expect(e.restPcts.map((x) => Math.round(x * 10) / 10)).toEqual([68.5, 71.5, 69.1, 66.5]);
    expect(e.chargingMaxV).toHaveLength(29);
    expect(Math.max(...e.chargingMaxV)).toBe(14.094);
  });

  test('raises ONE info advisory on the AGM, in plain words, and nothing else changes', () => {
    const e = ev(AG);
    const c = ctx({ vehicleName: 'Silverback Corolla', chemistry: Chemistry.AGM, agmCharging: e, now: AG.now });
    const out = evaluateAlerts(c);
    expect(out.map((a) => [a.kind, a.severity])).toEqual([['agm_undercharge', 'info']]);
    expect(out[0].title).toBe('Silverback Corolla: AGM battery not reaching full charge');
    expect(out[0].body).toBe('All 4 readings taken after 12 hours or more parked in the last 30 days put this AGM battery under 80 % charge, '
      + 'and in 29 hours of driving the charging voltage never went above 14.09 V. An AGM battery is normally charged at 14.2 V or more, '
      + 'so it is probably not reaching full charge: the car\'s charging voltage looks low for an AGM. A full charge on a smart charger '
      + 'in AGM mode, then a day parked, will tell.');
    expect(evaluateAlerts({ ...c, chemistry: Chemistry.AGM, agmCharging: null })).toEqual([]);
  });

  test('never on the flooded Camry; never on an AGM whose car charges at 14.2 V or more (the Camry: 14.273 V since its new battery)', () => {
    const camry = ev(CM);
    expect(Math.max(...camry.chargingMaxV)).toBe(14.273);
    expect(kindsOf(ctx({ chemistry: Chemistry.Flooded, agmCharging: ev(AG) }))).not.toContain('agm_undercharge');
    expect(kindsOf(ctx({ chemistry: CM.battery.chemistry, agmCharging: camry }))).not.toContain('agm_undercharge');
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: { restPcts: ev(AG).restPcts, chargingMaxV: camry.chargingMaxV } }))).not.toContain('agm_undercharge');
    for (const chem of [Chemistry.EFB, Chemistry.Gel, null, undefined]) {
      expect(kindsOf(ctx({ chemistry: chem, agmCharging: ev(AG) }))).not.toContain('agm_undercharge');
    }
  });

  test('thin evidence, one full rest, or readings from before the battery was fitted: nothing', () => {
    const e = ev(AG);
    expect(AGM_ADVISORY).toEqual({ fullPct: 80, chargeV: 14.2, minRests: 3, minChargingHours: 3, windowDays: 30 });
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: { ...e, restPcts: e.restPcts.slice(0, 2) } }))).toEqual([]);
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: { ...e, chargingMaxV: e.chargingMaxV.slice(0, 2) } }))).toEqual([]);
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: { ...e, restPcts: [...e.restPcts, 80] } }))).toEqual([]);
    // Fitted after the readings (a battery swap): its own rests only.
    const swapped = ev(AG, { installedAt: 1794943244 });
    expect(swapped.restPcts).toEqual([]);
    expect(kindsOf(ctx({ chemistry: Chemistry.AGM, agmCharging: swapped }))).toEqual([]);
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

  test('re-run: still soh_watch, still warn - but "check the CCA rating on the label", never "plan a replacement"', () => {
    const a = one(ctx({ vehicleName: 'Luke v2.2', soh: sohOf('rated'), installedAt: N.battery.installed_at, now: N.alert.created_at }), 'soh_watch')!;
    expect(a.severity).toBe('warn');
    expect(a.title).toBe('Luke v2.2: new battery reads weaker than its rating');
    expect(a.body).toMatch(/^The newest measurement-grade starts, rested or not, put the battery's health below the watch line \(75 %\)/);
    expect(a.body).toMatch(/This battery was fitted 1 day ago/);
    expect(a.body).toMatch(/rated reference disagrees with this battery's measurement: check the CCA rating printed on the label/);
    expect(a.body).not.toMatch(/plan a replacement/);
  });

  test('keyed off the RAISING figure\'s basis and the fit date: a baseline, an assumed rating, an old battery keep the old words', () => {
    const at = (soh: SohResult, installedAt: number | null) => one(ctx({ soh, installedAt, now: N.alert.created_at }), 'soh_watch')!;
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
    const r = one(ctx({ soh: sohOf('rated', { legacy: { soh: 0.3, band: 'replace', confidence: 0.6, n: 5, basis: 'rated' } } as Partial<SohResult>), installedAt: N.battery.installed_at, now: N.alert.created_at }), 'soh_replace')!;
    expect(r.severity).toBe('critical');
    expect(r.title).toBe('Car: new battery reads far weaker than its rating');
    expect(r.body).not.toMatch(/stranded|plan a replacement/);
    expect(r.body).toMatch(/If the label matches, have the battery load-tested\.$/);
  });
});
