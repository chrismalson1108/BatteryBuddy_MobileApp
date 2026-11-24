/// <reference types="node" />
/**
 * OPEN_WORK E45 (A2, the battery swap) on Luke's Camry, board 1c8f5733cfae - every check on the REAL rows of the swap
 * (fixtures/e45Swap_1c8f5733cfae.json, read-only bb-read of the mirror, 2026-11-20).
 *
 * The swap: the old battery d836d453 recorded removed 2026-11-16 18:56:02Z (1794855362); the new one c6a66965
 * installed 18:55:27Z (1794855327), entered 640 CCA / 50 Ah / group 35 / 'user' - byte-identical to the old entry.
 *  (a) #36/#37 (18:56:33Z / 18:56:44Z) carry the OLD battery_id; time attribution moves them to the new one, locally
 *      and in the mirror through the normal sync; the pull no longer restamps a battery's created_at.
 *  (b) the charge figure never quotes the old battery's 11-15 17:12Z 12.509 V rest or the board count anchored on it.
 *  (c) #49 (11-20 14:39:31Z: REST_8H clear, the log rested) is a FINAL 'unknown' and no longer blocks the baseline.
 *  (d) the new battery learns its own reference from its first starts and reads near 100 % with a range; the rated
 *      basis read 67.4 % and raised soh_watch. No other battery in the mirror qualifies, so the old battery's figure
 *      and every replay are unchanged.
 *  (e) the install-date write-back fires once and respects the two-phone guard.
 *  (f) the replace flow notices a rating identical to the outgoing battery's.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import * as fs from 'fs';
import * as path from 'path';
import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { Chemistry, type CrankEvent } from '../src/device/contract';
import { rest8hFromFlags } from '../src/device/codec';
import {
  computeSoh, crankSegmentKey, learnedReference, LEARNED_MIN_STARTS, type GradedCrank, type LearnedReference,
} from '../src/domain/estimation';
import { restFromLog, restLogRows, restedStart, restUnknownIsFinal, timeFaultsOf, type RestLogRow } from '../src/domain/restClass';
import { decidedEarliest } from '../src/state/commissioningBaseline';
import {
  batteryChargeFromS, boardForBattery, chargeFigureArgs, restForBattery, socStateForBattery, type ShownRest,
} from '../src/domain/shownCharge';
import { boardCountFromEstimator } from '../src/domain/socCharge';
import { chargeFigure, seedSocFromOcv } from '../src/domain/socEstimation';
import { configWriteBack, newestBatteryRecord, sameRatingAsOutgoing, SAME_RATING_TEXT } from '../src/domain/configWriteBack';
import { coveringBattery, rekeyBatteryStale } from '../src/db';
import { fakeConfig } from '../test-utils/fakeTransport';
import { evaluateAlerts, type AlertContext } from '../src/domain/alerts';
import { sohTerms } from '../src/domain/bands';

const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'e45Swap_1c8f5733cfae.json'), 'utf8'));
const DEV = '1c8f5733cfae';
const OLD = 'd836d453-471a-4aab-8cf8-ae348e0c42c4';
const NEW = 'c6a66965-caac-440a-9e3d-55c689fc4f18';
const VEH = 'ca558784-c258-4665-9dbc-5a0746aa5190';
const REMOVED = 1794855362;
const INSTALLED = 1794855327;
type BatRow = { id: string; vehicle_id: string; device_id: string; chemistry: number; rated_cca: number; rated_ah: number;
  group_size: string; installed_at: number; removed_at: number | null; created_at: number; updated_at: number; rated_cca_source: string | null };
const BATS: BatRow[] = FX.batteries;
const bat = (id: string) => BATS.find((b) => b.id === id)!;
const ROWS: RestLogRow[] = (FX.samples as [number, number, number, number][]).map(([epoch_s, volts, amps]) => ({ epoch_s, volts, amps }));
const crankRow = (seq: number) => FX.cranks.find((c: any) => c.seq === seq);

function toCrank(c: any): CrankEvent {
  return {
    seq: c.seq, uptimeMs: c.uptime_ms, epochS: c.epoch_s, vRest: c.v_rest, vMin: c.v_min, iPeak: c.i_peak,
    durationMs: c.duration_ms, rInt: c.r_int, ccaEst: c.cca_est, tempC: c.temp_c, sampleCount: c.sample_count, flags: c.flags,
    bucketMs: c.bucket_ms, prePoints: c.pre_points ?? 0, vMax: c.v_max, iMax: c.i_max, iAtVmin: c.i_at_vmin,
    tVminMs: c.t_vmin_ms, tIpeakMs: c.t_ipeak_ms, tRecoverMs: c.t_recover_ms, tCatchMs: c.t_catch_ms,
  };
}
const BOARD = FX.cranks.map((c: any) => ({ seq: c.seq, epochS: c.epoch_s }));
/**
 * The board's live time-excluding annotations, as markCrankContext reads them (restClass.timeFaultsOf). INTERLEAVED
 * 2026-11-16 18:24:10Z lies in the 8 h before #38 and #39, so the shipped path classes them 'unknown', not 'restart'.
 */
const FAULTS = timeFaultsOf(FX.annotations, DEV);

/**
 * The new battery's starts (#36-#49 by time), marked as markCrankContext marks them: the rest class from the record's
 * bit, the other crank records and the real log; the capture revision the record carries (4); final 'unknown's.
 */
function newBatteryMarked(): GradedCrank[] {
  return FX.cranks.filter((c: any) => c.epoch_s >= REMOVED).map((c: any) => {
    const k = toCrank(c);
    const rows = restLogRows([...ROWS].sort((a, b) => a.epoch_s - b.epoch_s), k.epochS);
    const restClass = restedStart(k, rows, { cranks: BOARD, timeFaults: FAULTS });
    const restFinal = restClass === 'unknown' && restUnknownIsFinal(k);
    return { ...k, restClass, captureRev: c.capture_rev, dqKinds: [], ...(restFinal ? { restFinal } : {}) } as GradedCrank;
  });
}
const newestFirst = (cs: GradedCrank[]) => [...cs].sort((a, b) => ((b.epochS ?? 0) - (a.epochS ?? 0)) || (b.seq - a.seq));

/* ================================================================== (a) attribution by time */

describe('(a) a crank belongs to the battery fitted when it was taken', () => {
  const two = [bat(OLD), bat(NEW)];
  test('coveringBattery on the real rows: #35 the old battery, #36/#37 the new; the 35 s both cover, and no clock, are nobody\'s', () => {
    expect(coveringBattery(crankRow(35).epoch_s, two)).toBe(OLD);
    expect(coveringBattery(crankRow(36).epoch_s, two)).toBe(NEW);
    expect(coveringBattery(crankRow(37).epoch_s, two)).toBe(NEW);
    expect(coveringBattery(INSTALLED + 10, two)).toBeNull();     // installed 18:55:27, old removed 18:56:02: both
    expect(coveringBattery(null, two)).toBeNull();
    expect(coveringBattery(0, two)).toBeNull();
    expect(coveringBattery(1_600_000_000, two)).toBeNull();       // before the old battery's install
  });

  let nowSpy: jest.SpyInstance<number, []>;
  beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1795190000 * 1000); });
  afterEach(() => nowSpy.mockRestore());

  type Sync = typeof import('../src/lib/sync');
  type Repo = typeof import('../src/db');
  function load(cloud: FakeSupabase): { sync: Sync; DB: Repo } {
    let sync!: Sync; let DB!: Repo;
    jest.isolateModules(() => {
      jest.doMock('../src/lib/supabase', () => supabaseModule(cloud));
      jest.doMock('../src/state/store', () => ({ useApp: { getState: () => ({ transport: null, activeDeviceId: null }) } }));
      DB = require('../src/db');
      sync = require('../src/lib/sync');
    });
    return { sync, DB };
  }

  test('the mirror\'s rows pulled onto a phone: #36/#37 go to the new battery, the next push corrects the mirror, and created_at is kept', async () => {
    const OWNER = 'd77728b9-a80a-4036-9af0-b9ae5c0d0034';
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => Date.now() });
    cloud.seed('vehicles', [{ id: VEH, owner_id: OWNER, name: 'Luke v2.2', make: 'Toyota', model: 'Camry', year: 2016, vin: null, plate: null,
      color: null, archived_at: null, deleted_at: null, merged_into: null, created_at: 1793300884, updated_at: 1793300884 }]);
    cloud.seed('batteries', [bat(OLD), bat(NEW)].map((b) => ({ ...b, owner_id: OWNER, reserve_capacity_min: null, brand: null, part_number: null,
      barcode_raw: null, date_code: null, manufactured_at: null, baseline_resistance: null, baseline_source: null, notes: null, rating_standard: null })));
    cloud.seed('devices', [{ device_id: DEV, owner_id: OWNER, vehicle_id: VEH, transport: 'ble', firmware: '0.46.0', hardware: null, name: 'Luke v2.2' }]);
    cloud.seed('crank_events', FX.cranks.map((c: any) => ({ ...c, owner_id: OWNER, synced_at: '2026-11-20T15:00:00Z' })));
    const { sync, DB } = load(cloud);

    await sync.syncToCloud();
    const local = await DB.listCranksForSyncSince(DEV, -1, 100);
    const idOf = (seq: number) => local.find((c) => c.seq === seq)!.batteryId;
    expect(local).toHaveLength(FX.cranks.length);
    expect(idOf(36)).toBe(NEW);
    expect(idOf(37)).toBe(NEW);
    // Nothing else moved: the old battery's starts stay its own (W1-075), the new one's stay new.
    for (const c of FX.cranks) if (c.seq !== 36 && c.seq !== 37) expect(idOf(c.seq)).toBe(c.battery_id);
    expect(FX.cranks.filter((c: any) => c.seq <= 35).every((c: any) => c.battery_id === OLD)).toBe(true);
    // The pull no longer stamps a pulled battery with this phone's clock.
    expect((await DB.batteryById(NEW))!.created_at).toBe(1794855362);
    expect((await DB.batteryById(OLD))!.created_at).toBe(1793300884);

    // The normal push sends the corrected rows (the mark moved back to #35), and nothing restamps the batteries.
    await sync.syncToCloud();
    const mirror = cloud.tableRows('crank_events');
    expect(mirror.find((r) => r.seq === 36)!.battery_id).toBe(NEW);
    expect(mirror.find((r) => r.seq === 37)!.battery_id).toBe(NEW);
    expect(mirror.find((r) => r.seq === 35)!.battery_id).toBe(OLD);
    expect(cloud.tableRows('batteries').find((b) => b.id === NEW)!.created_at).toBe(1794855362);
    // Idempotent: a second pass corrects nothing.
    expect(await DB.reattributeCranksByTime(VEH)).toEqual([]);
  });

  test('a removal is sticky: a mirror row whose removed_at came back NULL does not reopen the old battery here', async () => {
    const OWNER = 'd77728b9-a80a-4036-9af0-b9ae5c0d0034';
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => Date.now() });
    // The mirror as a phone holding a pre-E45 copy (removed_at NULL, a newer stamp) would leave it.
    cloud.seed('vehicles', [{ id: VEH, owner_id: OWNER, name: 'Luke v2.2', archived_at: null, deleted_at: null, merged_into: null, created_at: 1793300884, updated_at: 1793300884 }]);
    cloud.seed('batteries', [{ ...bat(OLD), removed_at: null, updated_at: 1794900000 }, bat(NEW)]
      .map((b) => ({ ...b, owner_id: OWNER, baseline_resistance: null, baseline_source: null, notes: null })));
    const { sync, DB } = load(cloud);
    await DB.createVehicle({ id: VEH, name: 'Luke v2.2' } as never);
    for (const b of [bat(OLD), bat(NEW)]) await DB.createBattery({ ...b, vehicle_id: VEH } as never);
    cloud.fail('batteries', 'upsert', 'refused', 5);              // so the pull, not this phone's push, decides
    await sync.syncToCloud().catch(() => undefined);
    expect((await DB.batteryById(OLD))!.removed_at).toBe(REMOVED);
    expect(await DB.attributionStart(NEW, VEH)).toBe(REMOVED);
  });

  test('a corrected re-key goes up only from the phone whose id the battery intervals back: no ping-pong', () => {
    const covering = coveringBattery(crankRow(36).epoch_s, [bat(OLD), bat(NEW)]);
    expect(covering).toBe(NEW);
    expect(rekeyBatteryStale(NEW, OLD, covering)).toBe(true);     // the corrected phone sends
    expect(rekeyBatteryStale(OLD, NEW, covering)).toBe(false);    // the stale phone does not send it back
    expect(rekeyBatteryStale(NEW, NEW, covering)).toBe(false);
    expect(rekeyBatteryStale(null, NEW, covering)).toBe(false);   // never a NULL over the mirror's id
    // An ambiguous start (35 s both cover): nobody sends.
    const amb = coveringBattery(INSTALLED + 10, [bat(OLD), bat(NEW)]);
    expect(amb).toBeNull();
    expect(rekeyBatteryStale(NEW, OLD, amb)).toBe(false);
    expect(rekeyBatteryStale(OLD, NEW, amb)).toBe(false);
  });

  test('W1-075 the other way, another vehicle\'s battery, and NULL: an old start stamped NEW goes back; the rest are not touched', async () => {
    const { DB } = load(new FakeSupabase({ userId: 'o' }));
    const vid = await DB.createVehicle({ id: VEH, name: 'Camry' } as never);
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble' });
    for (const b of [bat(OLD), bat(NEW)]) await DB.createBattery({ ...b, vehicle_id: vid } as never);
    const other = await DB.createVehicle({ name: 'Van' });
    const otherBat = await DB.createBattery({ vehicle_id: other, installed_at: 1_700_000_000 });
    const k = (seq: number) => toCrank(crankRow(seq));
    await DB.insertCranks(DEV, NEW, [k(35)]);                      // the old battery's start, stamped NEW by mistake
    await DB.insertCranks(DEV, otherBat, [k(34)]);                 // another vehicle's battery
    await DB.insertCranks(DEV, null, [k(33)]);                     // unassigned: adoptOrphanCranks' business
    await DB.insertCranks(DEV, OLD, [k(36)]);
    await DB.setSyncWatermark('cranks', DEV, 49);
    const moved = await DB.reattributeCranksByTime(vid);
    expect(moved.map((m) => [m.seq, m.to]).sort()).toEqual([[35, OLD], [36, NEW]]);
    const rows = await DB.listCranksForSyncSince(DEV, -1, 100);
    expect(rows.find((c) => c.seq === 34)!.batteryId).toBe(otherBat);
    expect(rows.find((c) => c.seq === 33)!.batteryId).toBeNull();
    expect(await DB.syncWatermark('cranks', DEV)).toBe(34);       // re-sent from #35 on
  });
});

/* ================================================================== (c) a final 'unknown' */

describe('(c) #49 is a final unknown and no longer blocks the baseline', () => {
  const k49 = toCrank(crankRow(49));
  const sorted = [...ROWS].sort((a, b) => a.epoch_s - b.epoch_s);
  const rows = restLogRows(sorted, k49.epochS);
  test('the real record and log: bit clear, the log alone says rested, so restedStart is unknown - and the clear bit makes it final', () => {
    expect(rest8hFromFlags(k49.flags)).toBe(false);
    expect(restFromLog(k49, rows, { cranks: BOARD, timeFaults: FAULTS })).toBe('rested');
    expect(restedStart(k49, rows, { cranks: BOARD, timeFaults: FAULTS })).toBe('unknown');
    expect(restUnknownIsFinal(k49)).toBe(true);
    // Final whatever the log says: a clear bit can never give 'rested' (restedStart), and no annotation moves the bit.
    expect(restedStart(k49, [], { cranks: BOARD })).not.toBe('rested');
    // A set bit is never final (a later INTERLEAVED annotation can still make it rested); no bit (pre-0.34) neither.
    expect(restUnknownIsFinal({ ...k49, flags: k49.flags | 0x80 })).toBe(false);
    expect(restUnknownIsFinal({ flags: 0 })).toBe(false);
  });
  test('markCrankContext marks it final from the phone\'s own log (the real rows through src/db)', async () => {
    let DB!: typeof import('../src/db');
    let TH!: typeof import('../src/lib/tempHealth');
    jest.isolateModules(() => { DB = require('../src/db'); TH = require('../src/lib/tempHealth'); });
    await DB.insertSamples(DEV, (FX.samples as [number, number, number, number][])
      .map(([epochS, volts, amps, tempC]) => ({ epochS, volts, amps, tempC, soc: null })));
    const ks = FX.cranks.filter((c: any) => c.epoch_s >= REMOVED).map(toCrank);
    await DB.insertCranks(DEV, NEW, ks);
    const marked = await TH.markCrankContext(DEV, ks, { deviceCranks: BOARD });
    const m = (seq: number) => marked.find((c) => c.seq === seq)!;
    expect([m(49).restClass, m(49).restFinal]).toEqual(['unknown', true]);
    expect([m(40).restClass, m(40).restFinal]).toEqual(['rested', undefined]);
    expect([m(38).restClass, m(38).restFinal]).toEqual(['restart', undefined]);
  });

  test('decidedEarliest passes #49 when it is final, and stops at it when it is not', () => {
    const marked = newBatteryMarked();
    expect(marked.find((c) => c.seq === 49)!.restFinal).toBe(true);
    // A later start, rested at 25 C: before E45 it could never be decided.
    const later = { ...marked.find((c) => c.seq === 48)!, seq: 50, epochS: 1795300000, restClass: 'rested' as const };
    const withFinal = decidedEarliest([...marked, later]);
    expect(withFinal.map((c) => c.seq)).toContain(50);
    const without = decidedEarliest([...marked.map((c) => (c.seq === 49 ? { ...c, restFinal: undefined } : c)), later]);
    expect(without.map((c) => c.seq)).not.toContain(49);
    expect(without.map((c) => c.seq)).not.toContain(50);
  });
});

/* ================================================================== (d) the learned reference */

describe('(d) the new battery learns its own reference from its first starts', () => {
  const marked = newBatteryMarked();
  const learn = (over: Partial<Parameters<typeof learnedReference>[0]> = {}) => learnedReference({
    cranks: marked, chemistry: Chemistry.Flooded, installedAt: INSTALLED, createdAt: bat(NEW).created_at,
    replacedAtS: REMOVED, deviceCranks: BOARD, ...over,
  });
  const L = learn() as LearnedReference;
  const input = (learned: LearnedReference | null) => ({
    cranks: newestFirst(marked), legacyCranks: newestFirst(marked), ratedCca: 640, chemistry: Chemistry.Flooded,
    baselineResistance: null, learnedReference: learned, installedAt: INSTALLED, now: 1795190000, restedOcv: [],
    ratedCcaSource: 'user' as const, ratedAh: 50, deviceId: DEV, legacyAssumedRatedCca: 600,
  });

  test('the learning set: warm, measurement-grade, non-loaded restarts and rested starts, no re-crank, one segment', () => {
    expect(L).not.toBeNull();
    // #36/#37 are a re-crank pair 11 s apart; #38/#39 are 'unknown' (INTERLEAVED 11-16 18:24:10Z, a stale-clock row,
    // lies in their 8 h window, so the log cannot say what ran when); #40/#45/#47/#49 are below 21 C; #44 is a loaded
    // start. The rest are warm restarts: the set fills its fifth start at #48 (11-19 19:48Z).
    expect(L.seqs).toEqual([41, 42, 43, 46, 48]);
    expect(L.n).toBeGreaterThanOrEqual(LEARNED_MIN_STARTS);
    expect(L.restarts).toBe(L.n);                                   // every one a restart: the offset term applies
    expect(L.segment).toBe(crankSegmentKey({ captureRev: 4 }));
    // Median R25 4.756 mOhm over the five (4.669-4.879: the rank interval at n = 5 is min..max, 93.75 %). The audit's
    // 4.698 is the median of all 12 measurable starts, cold ones included.
    expect(L.r25 * 1000).toBeCloseTo(4.756, 3);
    expect([L.r25Lo * 1000, L.r25Hi * 1000].map((x) => Math.round(x * 1000) / 1000)).toEqual([4.669, 4.879]);
    expect(L.coverage).toBeCloseTo(0.9375, 4);
    expect(L.r25Lo).toBeLessThanOrEqual(L.r25);
    expect(L.r25Hi).toBeGreaterThanOrEqual(L.r25);
  });

  test('on the learned basis the new battery reads near 100 % with a range, Estimated at best, and raises no soh_watch', () => {
    const s = computeSoh(input(L));
    const rated = computeSoh(input(null));
    // The rated basis: the audit's 67.4 % (legacy point band 'watch' - the soh_watch raised 11-17 21:57Z).
    expect(rated.legacy.band).toBe('watch');
    expect(rated.legacy.soh!).toBeGreaterThan(0.64);
    expect(rated.legacy.soh!).toBeLessThan(0.70);
    // Learned: the reference is the battery's own first starts.
    expect(s.legacy.soh!).toBeGreaterThan(0.95);
    expect(s.legacy.band).toBe('good');
    // The headline has too few rested starts (2) for a band; the provisional figure and the subsets carry the basis.
    const q = s.subsets.all.q!;
    expect(q.caps).toContain('learned-basis');
    expect(q.terms.map((t) => t.id)).toEqual(expect.arrayContaining(['learned-scatter', 'learned-restart-offset']));
    expect(['estimated', 'rough', 'withheld']).toContain(q.tier);
    const scatter = q.terms.find((t) => t.id === 'learned-scatter')!;
    expect(scatter.lo + scatter.hi).toBeGreaterThan(0);
    // TWO-SIDED (review R-A2 B1): this battery's own rested starts #40/#45/#49 read 7.6/3.6/5.2 % BELOW the
    // restart-learned 4.756 mOhm, so the figure may be overstated - the low side is 8.4 points at 100 % (E44's +8.4 %).
    // Above, a figure clamped to 100 % has no room, so the high side is 0 here (the mid-range case is below).
    const offset = q.terms.find((t) => t.id === 'learned-restart-offset')!;
    expect(offset.lo).toBeCloseTo(8.4, 1);
    expect(offset.hi).toBeGreaterThanOrEqual(0);
    expect(q.lo!).toBeLessThanOrEqual(100 - 8.4);
    const ctx = (r: ReturnType<typeof computeSoh>): AlertContext => ({
      vehicleName: 'Luke v2.2', telemetry: null, socState: null, soh: r, recentCranks: [], installedAt: INSTALLED, lastSeenAt: null, now: 1795190600,
    });
    expect(evaluateAlerts(ctx(rated)).some((a) => a.kind === 'soh_watch')).toBe(true);
    expect(evaluateAlerts(ctx(s)).some((a) => a.kind === 'soh_watch' || a.kind === 'soh_replace')).toBe(false);
  });

  test('who learns: only this battery in the whole mirror - so the old battery and every replay are unchanged', () => {
    const replaced = (b: BatRow) => BATS.filter((o) => o.vehicle_id === b.vehicle_id && o.id !== b.id && o.removed_at != null)
      .reduce<number | null>((m, o) => (m == null || o.removed_at! > m ? o.removed_at! : m), null);
    const qualifies = BATS.filter((b) => learnedReference({
      cranks: marked, chemistry: Chemistry.Flooded, installedAt: b.installed_at, replacedAtS: replaced(b), deviceCranks: BOARD,
    }) != null).map((b) => b.id);
    expect(qualifies).toEqual([NEW]);
    // The old battery (and 733a's, and every battery installed in 2023): no reference, so computeSoh's input is the
    // pre-E45 input and its figure identical.
    expect(learn({ installedAt: bat(OLD).installed_at, replacedAtS: null })).toBeNull();
    // The swap recorded more than 7 days from the install date (a back-dated replacement), or never replacing
    // anything: no reference. created_at is not read (it is not stable across phones: review R-A2).
    expect(learn({ replacedAtS: INSTALLED + 8 * 86400 })).toBeNull();
    expect(learn({ installedAt: REMOVED - 8 * 86400 })).toBeNull();
    expect(learn({ createdAt: INSTALLED + 400 * 86400 })).toEqual(L);
    expect(learn({ replacedAtS: null })).toBeNull();
    // A capture segment other than the figure's: the rated basis stays.
    const s = computeSoh({ ...input({ ...L, segment: 'B' }) });
    expect(s.subsets.all.q?.caps ?? []).not.toContain('learned-basis');
  });

  test('the reference terms on a mid-range figure: the set\'s scatter both ways, the restart offset both ways', () => {
    const t = sohTerms({ precisionLo: 0.78, precisionHi: 0.82, value: 0.8, basis: 'learned', rho: 1.2,
      learned: { r25: L.r25, r25Lo: L.r25Lo, r25Hi: L.r25Hi, restarts: L.restarts }, ratedCcaSource: 'user', chem: Chemistry.Flooded,
      crankTemps: [30, 31, 32], ratedCca: 640, ratedAh: 50, deviceId: DEV, segment: L.segment });
    const scatter = t.terms.find((x) => x.id === 'learned-scatter')!;
    const offset = t.terms.find((x) => x.id === 'learned-restart-offset')!;
    expect(scatter.lo).toBeGreaterThan(0);
    expect(scatter.hi).toBeGreaterThan(0);
    // R_ref may be 8.4 % too HIGH: at rho 1.2 health moves down by 1.2 x 0.084 = 10.1 points (E44, this battery).
    expect(offset.lo).toBeCloseTo(100 * 1.2 * 0.084, 1);
    // R_ref may be 4.57 % too LOW: at rho 1.2 health moves up by 1.2 x (1 - 1/1.0457) = 5.2 points (733a).
    expect(offset.hi).toBeCloseTo(100 * 1.2 * (1 - 1 / 1.0457), 1);
    expect(t.caps).toContain('learned-basis');
    expect(t.caps).not.toContain('rated-basis');
    expect(t.terms.map((x) => x.id)).not.toContain('derate');
    // A set with no restart carries no offset.
    expect(sohTerms({ precisionLo: 0.78, precisionHi: 0.82, value: 0.8, basis: 'learned', rho: 1.2,
      learned: { r25: L.r25, r25Lo: L.r25Lo, r25Hi: L.r25Hi, restarts: 0 }, ratedCcaSource: 'user', chem: Chemistry.Flooded,
      crankTemps: [30], ratedCca: 640 }).terms.map((x) => x.id)).not.toContain('learned-restart-offset');
  });

  test('a commissioning baseline outranks it', () => {
    const s = computeSoh({ ...input(L), baselineResistance: 0.0047 });
    expect(s.subsets.all.q?.caps ?? []).not.toContain('learned-basis');
  });
});

/* ================================================================== (b) the charge figure */

describe('(b) the charge figure starts at the new battery', () => {
  const fromS = batteryChargeFromS(INSTALLED, REMOVED)!;
  const NOW = 1795190000;
  const oldRest = FX.ocv.find((r: any) => r.epoch_s === 1794762742);      // 11-15 17:12Z, 12.509 V, 12 h: the OLD battery
  const newRest = FX.ocv.find((r: any) => r.epoch_s === 1795112856);      // 11-19 18:27Z, 12.608 V, 65 min: the new one
  const est = FX.estimator;

  test('the boundary: the later of the install and the removal; none for a first battery', () => {
    expect(fromS).toBe(REMOVED);
    expect(batteryChargeFromS(INSTALLED, null)).toBeNull();
    expect(batteryChargeFromS(null, REMOVED)).toBe(REMOVED);
  });

  test('the board\'s count (anchor age byte 217 at 11-20 14:40:50Z) is refused: its anchor is the old battery\'s rest', () => {
    const board = boardCountFromEstimator({ row: est, firmware: '0.46.0', rows: [] })!;
    expect(board.anchored).toBe(true);
    expect(board.atS - board.anchorAgeMaxS!).toBeLessThan(fromS);
    const kept = boardForBattery(board, fromS)!;
    expect(kept.predatesBattery).toBe(true);
    expect(boardForBattery(board, null)!.predatesBattery).toBeUndefined();
    const f = chargeFigure({ socState: null, reading: null, lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW,
      battery: { rated_ah: 50, rated_cca: 640 }, board: kept, batteryFromS: fromS });
    expect(f.source).not.toBe('board');
    expect(f.pct).toBeNull();
    expect(f.boardRefused).toMatch(/before this battery was installed/);
    expect(f.label).toBe('no rest reading since this battery was installed');
  });

  test('the old 11-15 rest is never quoted; the new battery\'s own 11-19 reading is', () => {
    const rest = (r: any): ShownRest => ({ epochS: r.epoch_s, volts: r.volts, tempC: r.temp_c, tempValid: true, restedS: r.rested_s, drivenSince: true, excluded: null });
    expect(restForBattery(rest(oldRest), fromS)).toBeNull();
    expect(restForBattery({ ...rest(newRest), prior: { ...rest(oldRest), excluded: null } }, fromS)).toEqual(rest(newRest));
    const summary = (r: ShownRest | null) => ({
      socState: null, lastSample: null, lastRest: r, chargeInputs: null, battery: { chemistry: 0, rated_ah: 50, rated_cca: 640 },
      deviceId: DEV, chargeFromS: fromS,
    });
    const before = chargeFigure(chargeFigureArgs(summary(rest(oldRest)) as never, NOW));
    expect(before.pct).toBeNull();
    expect(before.label).toBe('no rest reading since this battery was installed');
    // Without the boundary (pre-E45) the same summary quoted the old battery's rest.
    const pre = chargeFigure(chargeFigureArgs({ ...summary(rest(oldRest)), chargeFromS: null } as never, NOW));
    expect(pre.label).not.toBe('no rest reading since this battery was installed');
    const after = chargeFigureArgs(summary(rest(newRest)) as never, NOW);
    expect(after.lastRest?.volts).toBe(newRest.volts);
  });

  test('a phone count seeded from the old 12-hour rest is unanchored for the new battery', () => {
    const seeded = seedSocFromOcv({ epoch_s: oldRest.epoch_s, volts: oldRest.volts, temp_c: oldRest.temp_c, rested_s: oldRest.rested_s },
      Chemistry.Flooded, oldRest.epoch_s + 600)!;
    expect(seeded.count!.anchored).toBe(true);
    const cut = socStateForBattery(seeded, fromS)!;
    expect(cut.count!.anchored).toBe(false);
    expect(socStateForBattery(seeded, null)).toBe(seeded);
    const later = { ...seeded, count: { ...seeded.count!, anchorEpochS: fromS + 3600 } };
    expect(socStateForBattery(later, fromS)!.count!.anchored).toBe(true);
  });
});

/* ================================================================== (e) the install-date write-back */

describe('(e) the new install date reaches the board once, never from a phone that is behind', () => {
  const board = (installedAt: number | null) => fakeConfig({ ratedCca: 640, ratedAh: 50, installedAt });
  const NB = { chemistry: 0, rated_cca: 640, rated_ah: 50, installed_at: INSTALLED };
  const OB = { chemistry: 0, rated_cca: 640, rated_ah: 50, installed_at: bat(OLD).installed_at };
  test('a board still on the old date gets the new one, once', () => {
    const next = configWriteBack(board(bat(OLD).installed_at), NB, true, { newest: true })!;
    expect(next.installedAt).toBe(INSTALLED);
    expect(configWriteBack(next, NB, true, { newest: true })).toBeNull();
  });
  test('the two-phone guard: a phone that has not pulled the swap writes nothing over the board\'s newer date', () => {
    expect(configWriteBack(board(INSTALLED), OB, false, { newest: true })).toBeNull();
  });
  test('only the newest battery record is written', () => {
    expect(newestBatteryRecord(bat(NEW), [bat(OLD), bat(NEW)])).toBe(true);
    expect(newestBatteryRecord(bat(OLD), [bat(OLD), bat(NEW)])).toBe(false);
    expect(configWriteBack(board(INSTALLED), OB, true, { newest: false })).toBeNull();
  });
});

/* ================================================================== (f) the replace flow */

describe('(f) the replace flow notices a rating copied from the outgoing battery', () => {
  test('640 / 50 / 35 typed as the user\'s own figure, as on 11-16: noticed; read off the label, or different: not', () => {
    const next = { rated_cca: 640, rated_ah: 50, group_size: '35', rated_cca_source: 'user' };
    expect(sameRatingAsOutgoing(next, bat(OLD))).toBe(true);
    expect(sameRatingAsOutgoing({ ...next, rated_cca_source: 'label' }, bat(OLD))).toBe(false);
    expect(sameRatingAsOutgoing({ ...next, rated_cca: 680 }, bat(OLD))).toBe(false);
    expect(sameRatingAsOutgoing({ ...next, rated_ah: 45 }, bat(OLD))).toBe(false);
    expect(sameRatingAsOutgoing(next, null)).toBe(false);
    expect(SAME_RATING_TEXT).toBe("Same rating as the battery you're replacing - check the new label");
  });
});
