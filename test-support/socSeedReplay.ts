/**
 * B4.4: the B3.2 hand-off "histories with no board 12-hour reading and only 4-12 h phone rests, scored
 * against batch-1 head" (OPEN_WORK E4, B3.2's list for B4.4, item 5).
 *
 * WHAT CHANGED UNDER THE ALERT. B3.2 (OCV-10) moved the phone's own OCV row from 4 h of quiet to 12 h
 * (shouldRecordLiveOcv, with the count's quietS in place of the legacy restedSeconds). A car whose rests
 * are all 4-12 h therefore stores phone rows on batch-1 head and none on this branch. The legacy SoC
 * fields are seeded from stored rows in exactly two places, and both are replayed here with each
 * version's own code:
 *  - A, the connect fallback (store.ts connectInner): no persisted state and no RawState seed, so the
 *    phone seeds from the newest of its 10 newest stored rows with rested_s >= SETTLED_REST_S
 *    (seedSocFromOcv); with none, the live state is initialSocState(). Modelled as a fresh connect at
 *    every replay hour with the rows the phone had written by then, the alert pass reading that state.
 *  - B, fleetCharge with no persisted state: seedFromPick over buildRests (log + stored rows), which is
 *    replayChargeHourly's 'disconnected' mode with the derived rows as the fixture's ocvReadings.
 *
 * The rows: a phone connected throughout, stepping stepSoc over every row (store.ts's live step; engine
 * and charging taken as V >= 13.2 V), writing a row whenever the version's shouldRecordLiveOcv passes
 * (batch-1: the legacy restedSeconds >= 4 h; branch: count.quietS >= 12 h) and DB.recordOcv's
 * shouldRecordOcv admits it. That is the most rows a phone could have written, so batch-1's column is
 * as favourable to raising as it can be.
 *
 * ⚠️ THE SAME FILE RUNS ON BATCH-1 HEAD (349b78c). Its "before" column
 * (__tests__/fixtures/socSeedReplay_before.json) was produced by copying this file alone into a `git
 * archive` of 349b78c, whose own harness was patched only as for alertReplay_before.json (the charge
 * replay's state carries restedSeconds and driftAh). Branch-only entry points are reached by feature
 * detection: on batch-1 the soc rule reads only the SocState, so A takes the fallback seed directly and no
 * figure is computed; on the branch A runs replayChargeHourly's `disconnectedState` option so the alert
 * also sees the displayed figure, the withheld count's ceiling and today's seed (AlertContext.legacySeed).
 *
 * RESULT (pinned in __tests__/socSeedReplay.test.ts): without today's seed the branch lost 16 of batch-1's
 * 21 connect-fallback raising hours (12 of them at a true SoC under 50 %), so the seed rule was added as
 * an OR (alerts.ts socLevel 'seed'); with it no hour is lower on either path.
 *
 * SYNTHETIC (B2.3 generator, model-conditional): a regression comparison of two versions' decisions on the
 * same histories, not accuracy evidence.
 */
import { makeBattery } from './synth/battery';
import { asFixture, makeScenario } from './synth/scenario';
import { makeRng } from './synth/noise';
import { VEHICLE_PROFILES } from './synth/vehicle';
import { replayChargeHourly } from './backtest/replay';
import { entry, tryModule } from './backtest/adapters';
import type { Fixture, FixtureOcvReading } from './backtest/types';
import { Chemistry, CHARGING_VOLTS, TFlag } from '../src/device/contract';
import { SETTLED_REST_S, socFromOcvChecked } from '../src/domain/chemistry';
import {
  initialSocState, seedSocFromOcv, shouldRecordLiveOcv, shouldRecordOcv, stepSoc, type SocState,
} from '../src/domain/estimation';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ctx = Record<string, any>;
interface Cand { kind: string; severity: string; body: string }

const A = () => tryModule('src/domain/alerts') as any;
const baseCtx = (now: number, over: Ctx = {}): Ctx => ({
  vehicleName: 'V', telemetry: null, socState: null, soh: null, recentCranks: [], installedAt: null, lastSeenAt: null, now, ...over,
});
const tag = (c: Cand) => `${c.kind}:${c.severity}`;
/** LOG_GAP_S (restClock.ts, 300 s): a longer row gap is integrated as nothing. Literal so batch-1 loads it too. */
const GAP_S = 300;

export interface SeedHistory {
  seed: number;
  fx: Fixture;
  battery: { rated_ah: number; rated_cca: number; chemistry: Chemistry };
  /** The longest park in the history, hours (the generator's maxParkH bound). */
  maxParkH: number;
  /** True SoC at the newest generated row at or before each replay hour. */
  truthAt: (tS: number) => number | null;
}

/**
 * The histories: B2.3 batteries across CCA, capacity, chemistry and zeroing, on a car that keeps the battery
 * low - a parked draw of 0.30-0.45 A (under the 0.5 A quiet line, so a park still counts as a rest) and an
 * alternator at 13.20-13.30 V - with every park capped at 8-11 h (makeScenario maxParkH: short drives are
 * inserted), so no rest reaches 12 h. True SoC passes through 20-50 % in the first day or so of each.
 */
export const SEED_HISTORY_SEEDS = [4410, 4411, 4412, 4413, 4414, 4415, 4416, 4417, 4418, 4419, 4420, 4421] as const;

export function seedHistory(seed: number): SeedHistory {
  const r = makeRng(seed);
  const ah = Math.round(r.uniform(35, 95));
  const cca = Math.round(r.uniform(Math.max(300, 3 * ah), Math.min(1000, 28 * ah)));
  const chem = [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB][seed % 3];
  const zeroed = seed % 2 === 1;
  const maxParkH = 8 + (seed % 4);
  const battery = makeBattery({ cca, ah, chem, seed });
  const vehicle = { ...VEHICLE_PROFILES.quiet, label: 'low-charge car: parked draw, weak alternator (synthetic)', altV: [13.2, 13.3] as const, baseDrawA: r.uniform(0.2, 0.35) };
  const sc = makeScenario({
    battery, vehicle, climate: { label: 'mild', minC: 12, ampC: 12, tzOffsetH: -5, dailyJitterC: 1 },
    days: 3, drivesPerDay: 0, skipDayP: 0, maxParkH, seed, initialSoc: r.uniform(0.1, 0.22),
    offset: zeroed ? { kind: 'zeroed', fit: '733a', zeroTempC: 25, itc: false } : { kind: 'unzeroed', fit: '733a' },
  });
  const fx = asFixture(sc.fixture);
  const ts = fx.samples.map((x) => x.epoch_s);
  const soc = sc.truth.samples.soc;
  const gen = sc.truth.samples.generated;
  const truthAt = (tS: number) => {
    let lo = 0; let hi = ts.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] <= tS) lo = m + 1; else hi = m; }
    for (let k = lo - 1; k >= 0; k--) if (gen[k]) return soc[k];
    return null;
  };
  return { seed, fx, battery: { rated_ah: ah, rated_cca: cca, chemistry: chem }, maxParkH, truthAt };
}

/** The phone rows a phone connected throughout would have written, under THIS checkout's write rule. */
export function phoneOcvRows(h: SeedHistory): FixtureOcvReading[] {
  const { fx, battery } = h;
  const rows = fx.samples.filter((x) => x.volts != null).sort((a, b) => a.epoch_s - b.epoch_s);
  let s: SocState = initialSocState();
  let last: { epochS: number; restedS: number } | null = null;
  const out: FixtureOcvReading[] = [];
  for (let k = 0; k < rows.length; k++) {
    const x = rows[k];
    const dt = k > 0 ? x.epoch_s - rows[k - 1].epoch_s : 0;
    const v = x.volts as number;
    const engine = v >= CHARGING_VOLTS;
    const tempValid = x.temp_c != null && Number.isFinite(x.temp_c);
    s = stepSoc(s, {
      volts: v, amps: Number.isFinite(x.amps) ? (x.amps as number) : 0, tempC: tempValid ? (x.temp_c as number) : Number.NaN, tempValid,
      dtSeconds: dt > 0 && dt <= GAP_S ? dt : 0, chemistry: battery.chemistry, capacityAh: battery.rated_ah,
      counterCapacityAh: battery.rated_ah, engineRunning: engine, charging: engine, nowS: x.epoch_s, shuntMicroOhm: 100,
    } as any);
    // store.ts: batch-1 passes the legacy restedSeconds; the branch passes the count's quietS (B3.2).
    const restArg = (s as any).count ? ((s as any).count.quietS ?? 0) : s.restedSeconds;
    const flags = engine ? TFlag.ENGINE_RUNNING | TFlag.CHARGING : TFlag.AT_REST;
    if (!shouldRecordLiveOcv(restArg, flags, tempValid)) continue;
    const next = { epochS: x.epoch_s, restedS: Math.round(restArg) };
    if (!shouldRecordOcv(last, next)) continue;
    last = next;
    out.push({
      device_id: fx.header.device, epoch_s: x.epoch_s, epoch_true_s: x.epoch_s, volts: v, temp_c: x.temp_c,
      soc: socFromOcvChecked(v, battery.chemistry, x.temp_c, tempValid), rested_s: next.restedS, temp_frozen: false,
    } as unknown as FixtureOcvReading);
  }
  return out;
}

/** store.ts connectInner's fallback over the rows stored by tS (newest 10, first with rested_s >= SETTLED_REST_S). */
export function connectFallbackState(stored: readonly FixtureOcvReading[], chem: Chemistry, tS: number): SocState {
  const newest10 = stored.filter((r) => r.epoch_true_s <= tS).sort((a, b) => b.epoch_true_s - a.epoch_true_s).slice(0, 10);
  const settled = newest10.find((r) => (r.rested_s ?? 0) >= SETTLED_REST_S) ?? null;
  const seed = settled
    ? seedSocFromOcv({ epoch_s: settled.epoch_true_s, volts: settled.volts, temp_c: settled.temp_c ?? null, rested_s: settled.rested_s }, chem, tS)
    : null;
  return seed ?? initialSocState();
}

export interface SeedStep { t: number; truth: number | null; cands: string[]; by: string[]; bodies: string[] }
export interface SeedReplay {
  seed: number;
  maxParkH: number;
  /** Phone rows written, and the longest rested_s among them (seconds). */
  rows: number;
  maxRowRestedS: number | null;
  /** A: a fresh connect at each hour (soc candidates of that one pass). */
  fallback: SeedStep[];
  /** B: fleetCharge with no persisted state, hour by hour (soc candidates). */
  fleet: SeedStep[];
}

/** soc candidates and the rules that raised them (socLevel on the branch; batch-1 has only today's rule). */
function socCands(ctx: Ctx): { cands: string[]; by: string[]; bodies: string[] } {
  const a = A();
  const cands: Cand[] = a.evaluateAlerts(ctx).filter((c: Cand) => c.kind.startsWith('soc_'));
  const by: string[] = typeof a.socLevel === 'function' ? a.socLevel(ctx).by : (cands.length ? ['legacy'] : []);
  return { cands: cands.map(tag), by, bodies: cands.map((c) => c.body) };
}

/** `withoutSeed`: the branch with AlertContext.legacySeed withheld (the counterfactual the seed rule answers). */
export function runSeedReplay(h: SeedHistory, opts: { withoutSeed?: boolean } = {}): SeedReplay {
  const seedOf = (hr: any) => (opts.withoutSeed ? null : hr.legacySeed ?? null);
  const rows = phoneOcvRows(h);
  const fx: Fixture = { ...h.fx, ocvReadings: rows, estimator: [] };
  const chem = h.battery.chemistry;
  const b = h.battery;
  const pcq = entry<(...x: any[]) => any>('src/domain/socCharge', 'phoneCountQualified');
  const ceilingOf = entry<(...x: any[]) => number | null>('src/domain/alerts', 'countCeilingPct');
  // The branch's alert pass also reads the displayed figure and the withheld count's ceiling (C1).
  const qualified = !!entry('src/domain/alertInputs', 'chargeAlertInputs') && !!pcq && !!ceilingOf;
  const ceiling = (st: any, cal: any) => {
    if (!qualified || !st?.count?.anchored || !Number.isFinite(st.count.soc)) return null;
    const hi = ceilingOf!(st.count.soc * 100, pcq!(st, { battery: b, cal: cal ?? null, chem }));
    return hi != null ? { hiPct: hi } : null;
  };
  const step = (hr: any, extra: Ctx): SeedStep => ({ t: hr.t, truth: h.truthAt(hr.t), ...socCands(baseCtx(hr.t, extra)) });

  let fallback: SeedStep[];
  if (qualified) {
    fallback = replayChargeHourly(fx, 'disconnected', { disconnectedState: (H: number) => connectFallbackState(rows, chem, H) } as any)
      .map((hr: any) => step(hr, { socState: hr.state, charge: hr.figure?.q ?? null, chargeCeiling: ceiling(hr.state, hr.cal), legacySeed: seedOf(hr) }));
  } else {
    fallback = replayChargeHourly(fx, 'disconnected')
      .map((hr: any) => step(hr, { socState: connectFallbackState(rows, chem, hr.t) }));
  }
  const fleet = replayChargeHourly(fx, 'disconnected').map((hr: any) => step(hr, qualified
    ? { socState: hr.state, charge: hr.figure?.q ?? null, chargeCeiling: ceiling(hr.state, hr.cal), legacySeed: seedOf(hr) }
    : { socState: hr.state }));
  return {
    seed: h.seed, maxParkH: h.maxParkH, rows: rows.length,
    maxRowRestedS: rows.length ? Math.max(...rows.map((r) => r.rested_s)) : null,
    fallback, fleet,
  };
}

export function runAllSeedReplays(): SeedReplay[] {
  return SEED_HISTORY_SEEDS.map((s) => runSeedReplay(seedHistory(s)));
}
