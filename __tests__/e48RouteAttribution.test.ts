/**
 * E48: a phone's route is a car's only with evidence the phone was in that car.
 *
 * On 2026-12-02 a phone with the Corolla's parking-spot geofence armed left in ANOTHER car. Its route was held (E45)
 * and then released as the Corolla's because someone else started the Corolla during it, with their own phone linked
 * and recording the true route. Both phones' fixes ended up interleaved under the Corolla's board, 3-12 km apart.
 *
 * Every fixture here is SYNTHETIC (location history is private): a board log at the real cadences (60 s parked, 10 s
 * running), straight-line tracks at 15 m/s with a fix every 5 s, and an engine run placed as the real cases had it.
 * Through the real src/db (sqlite shim) for the hold, the repair and the read filter.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import * as fs from 'fs';
import * as path from 'path';
import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import {
  attributeFixes, DIVERGED_M, divergence, fixKey, HELD_END_EARLY_S, HELD_START_LATE_S, judgeHeldRoute, prepareEvidence,
  ROUTE_REFUSAL_DETECTOR, ROUTE_REFUSAL_KIND, type HeldFix, type HeldSessionFacts,
} from '../src/domain/routeAttribution';

type Repo = typeof import('../src/db');
type Holds = typeof import('../src/lib/routeHolds');
type Sync = typeof import('../src/lib/sync');

function load(cloud: FakeSupabase | null = null): { DB: Repo; holds: Holds; sync: Sync } {
  let DB!: Repo; let holds!: Holds; let sync!: Sync;
  jest.isolateModules(() => {
    jest.doMock('../src/lib/supabase', () => supabaseModule(cloud));
    jest.doMock('../src/state/store', () => ({ useApp: { getState: () => ({ transport: null, activeDeviceId: null }) } }));
    DB = require('../src/db');
    holds = require('../src/lib/routeHolds');
    sync = require('../src/lib/sync');
  });
  return { DB, holds, sync };
}

/* ---- the synthetic world -------------------------------------------------- */

const DEV = 'e48a0b0c0d0e';
const VID = 'e48e48e4-8e48-4e48-8e48-e48e48e48e48';
const OWNER = 'owner-e48';
/** 2027-01-15 00:00Z: nowhere near any real row. */
const T0 = 1_800_000_000;
const NOW_S = T0 + 86_400;
const HOME = { lat: 40.0, lng: -100.0 };

interface Run { from: number; to: number }

/** The board's log: every 60 s parked (12.5 V, ~0 A), every 10 s with the engine running (14.0 V, charging). */
function boardLog(from: number, to: number, runs: readonly Run[]): { epoch_s: number; volts: number; amps: number }[] {
  const out: { epoch_s: number; volts: number; amps: number }[] = [];
  for (let t = from; t <= to;) {
    const on = runs.some((r) => t >= r.from && t <= r.to);
    out.push({ epoch_s: t, volts: on ? 14.0 : 12.5, amps: on ? 8 : 0.1 });
    const next = runs.find((r) => r.from > t && r.from < t + 60);
    t = on ? t + 10 : next ? next.from : t + 60;
  }
  return out;
}

/** A phone's fixes: driving at `mps` on a bearing from `from` to `driveTo`, then still until `to`; a fix every 5 s. */
function track(o: {
  from: number; driveTo: number; to?: number; start?: { lat: number; lng: number }; bearingDeg?: number; mps?: number; acc?: number;
}): HeldFix[] {
  const start = o.start ?? HOME, mps = o.mps ?? 15, b = ((o.bearingDeg ?? 90) * Math.PI) / 180;
  const mPerDegLat = 111_320, mPerDegLng = 111_320 * Math.cos((start.lat * Math.PI) / 180);
  const out: HeldFix[] = [];
  for (let t = o.from; t <= (o.to ?? o.driveTo); t += 5) {
    const s = Math.min(t, o.driveTo) - o.from;
    out.push({
      epoch_s: t, lat: start.lat + (mps * s * Math.cos(b)) / mPerDegLat, lng: start.lng + (mps * s * Math.sin(b)) / mPerDegLng,
      accuracy_m: o.acc ?? 5, speed_mps: t <= o.driveTo ? mps : 0,
    });
  }
  return out;
}

const NOT_HEARD = (fixes: readonly HeldFix[]): HeldSessionFacts => ({ drivingFixes: fixes.length, linkedDrivingFixes: 0 });

/**
 * TODAY'S CASE (12-02, times relative): this phone leaves the spot at T0 (19:50:01) in another car, drives west for
 * 26 min and stands still until T0+1920 (20:22:01). The Corolla's engine runs T0+973..T0+2848 (20:06:14-20:37:29),
 * driven by someone else whose phone records the true route, north-east of the spot. Its crank record is in the window.
 */
const TODAY = {
  run: { from: T0 + 973, to: T0 + 2848 },
  crank: T0 + 963,
  mine: () => track({ from: T0, driveTo: T0 + 1560, to: T0 + 1920, bearingDeg: 270 }),
  theirs: () => track({ from: T0 + 982, driveTo: T0 + 2842, start: { lat: HOME.lat + 0.01, lng: HOME.lng + 0.01 }, bearingDeg: 45, mps: 12 }),
};

/* ---- the rule (pure) ------------------------------------------------------ */

describe('judgeHeldRoute: released only with evidence this phone was in this car', () => {
  const evOf = (runs: Run[], cranks: number[] = [], from = T0 - 7200, to = T0 + 10_800) =>
    prepareEvidence(boardLog(from, to, runs), [], [], DEV, cranks);

  it('today\'s two cars: refused - another phone with the car was kilometres away while the engine ran', () => {
    const ev = evOf([TODAY.run], [TODAY.crank]);
    const mine = TODAY.mine();
    const j = judgeHeldRoute(ev, mine, TODAY.theirs(), NOT_HEARD(mine));
    expect(j).toMatchObject({ verdict: 'not-car', why: 'elsewhere' });
    // The window rule this replaces said 'car' here: the run overlaps the hold.
    expect(attributeFixes(DEV, mine, boardLog(T0 - 7200, T0 + 10_800, [TODAY.run])).kept).toHaveLength(mine.length);
  });

  it('today\'s case with no crank record near it: refused on its own motion - it drove 16 min while the log shows the car parked', () => {
    const mine = TODAY.mine();
    expect(judgeHeldRoute(evOf([TODAY.run]), mine, [], NOT_HEARD(mine))).toMatchObject({ verdict: 'not-car', why: 'drove-while-parked' });
  });

  it('today\'s case before the other phone\'s route has synced, the crank in the window: stays held, never released', () => {
    const mine = TODAY.mine();
    expect(judgeHeldRoute(evOf([TODAY.run], [TODAY.crank]), mine, [], NOT_HEARD(mine)).verdict).toBe('pending');
  });

  it('a normal single-phone drive: released - it drove from 150 s after the engine started to 30 s before it stopped', () => {
    const run = { from: T0, to: T0 + 1500 };
    const mine = track({ from: T0 + 150, driveTo: T0 + 1470, to: T0 + 1500 });
    expect(judgeHeldRoute(evOf([run], [T0 - 10]), mine, [], NOT_HEARD(mine))).toMatchObject({ verdict: 'car', why: 'timing' });
  });

  it('two phones in the same car: released - the linked phone\'s route runs beside it, metres away', () => {
    const run = { from: T0, to: T0 + 1500 };
    const passenger = track({ from: T0 + 150, driveTo: T0 + 1470, to: T0 + 1500 });
    // The driver's phone heard the engine (an engine session, already under the board): sitting in the car from the
    // start, then the same road 15 m off, its fixes 2 s from the passenger's.
    const beside = { lat: HOME.lat + 0.000135, lng: HOME.lng };
    const driver = [
      ...track({ from: T0 + 12, driveTo: T0 + 12, to: T0 + 147, start: beside }),
      ...track({ from: T0 + 152, driveTo: T0 + 1472, start: beside }).map((f) => ({ ...f, lng: f.lng + 2 * 15 / (111_320 * Math.cos(40 * Math.PI / 180)) })),
    ];
    const dv = divergence(passenger, driver);
    expect(dv.apart).toBe(0);
    expect(dv.with).toBeGreaterThan(200);
    expect(judgeHeldRoute(evOf([run], [T0 - 10]), passenger, driver, NOT_HEARD(passenger))).toMatchObject({ verdict: 'car' });
  });

  it('a phone that left before the engine started: never released (refused on its motion; held when a crank is near)', () => {
    const run = { from: T0 + 600, to: T0 + 2400 };
    // It drove off at T0 in another car; ten minutes later someone started this car and drove it, no phone recording.
    const mine = track({ from: T0, driveTo: T0 + 1500, to: T0 + 1800, bearingDeg: 180 });
    expect(judgeHeldRoute(evOf([run]), mine, [], NOT_HEARD(mine))).toMatchObject({ verdict: 'not-car', why: 'drove-while-parked' });
    expect(judgeHeldRoute(evOf([run], [T0 + 590]), mine, [], NOT_HEARD(mine)).verdict).toBe('pending');
  });

  it('a late arming - the geofence exit 9 min after the engine started (a pick-up): released only if this phone heard the board while it drove', () => {
    const run = { from: T0, to: T0 + 1500 };
    const mine = track({ from: T0 + 540, driveTo: T0 + 1470, to: T0 + 1500 });
    expect(540).toBeGreaterThan(HELD_START_LATE_S);
    const ev = evOf([run], [T0 - 10]);
    expect(judgeHeldRoute(ev, mine, [], NOT_HEARD(mine))).toMatchObject({ verdict: 'not-car', why: 'mistimed' });
    // Linked to the board for most of its driving: in the car (the live release's own evidence, kept with the hold).
    const heard = { drivingFixes: mine.length, linkedDrivingFixes: mine.length - 5 };
    expect(judgeHeldRoute(ev, mine, [], heard)).toMatchObject({ verdict: 'car', why: 'heard' });
    // A few seconds of another car's board while leaving one driveway is not "heard".
    expect(judgeHeldRoute(ev, mine, [], { drivingFixes: mine.length, linkedDrivingFixes: 3 }).verdict).toBe('not-car');
  });

  it('heard while driving does not outweigh driving while the car was parked', () => {
    const mine = TODAY.mine();
    expect(judgeHeldRoute(evOf([TODAY.run]), mine, [], { drivingFixes: mine.length, linkedDrivingFixes: mine.length }))
      .toMatchObject({ verdict: 'not-car', why: 'drove-while-parked' });
  });

  it('the phone that heard the board is preferred over a diverging track (11-30: the linked phone\'s route against a wrong one)', () => {
    const run = { from: T0, to: T0 + 1500 };
    const mine = track({ from: T0 + 160, driveTo: T0 + 1400, to: T0 + 1500 });
    const wrong = track({ from: T0 + 500, driveTo: T0 + 2500, start: { lat: HOME.lat - 0.06, lng: HOME.lng }, bearingDeg: 0 });
    const ev = evOf([run], [T0 - 10]);
    expect(judgeHeldRoute(ev, mine, wrong, { drivingFixes: mine.length, linkedDrivingFixes: mine.length }).verdict).toBe('car');
    // Not heard, but timed to the run (+160 s / -100 s): the other track may be the wrong one, not yet refused by its
    // own phone - "elsewhere" is symmetric. Held, never refused (E48 review).
    expect(judgeHeldRoute(ev, mine, wrong, NOT_HEARD(mine))).toMatchObject({ verdict: 'pending', why: 'contested' });
    // Not heard and not timed to the run: refused.
    const late = track({ from: T0 + 600, driveTo: T0 + 1400, to: T0 + 1500 });
    expect(judgeHeldRoute(ev, late, wrong, NOT_HEARD(late))).toMatchObject({ verdict: 'not-car', why: 'elsewhere' });
  });

  it('a diary row saying "linked" (a hold from before v27) outweighs a diverging track only with the timing (E48 review)', () => {
    const run = { from: T0, to: T0 + 1500 };
    const wrong = track({ from: T0 + 500, driveTo: T0 + 2500, start: { lat: HOME.lat - 0.06, lng: HOME.lng }, bearingDeg: 0 });
    const ev = evOf([run], [T0 - 10]);
    const diary = (fixes: readonly HeldFix[], said: boolean | null): HeldSessionFacts =>
      ({ drivingFixes: fixes.length, linkedDrivingFixes: null, diaryLinked: said });
    const timed = track({ from: T0 + 160, driveTo: T0 + 1400, to: T0 + 1500 });
    const late = track({ from: T0 + 600, driveTo: T0 + 1400, to: T0 + 1500 });
    expect(judgeHeldRoute(ev, timed, wrong, diary(timed, true))).toMatchObject({ verdict: 'car', why: 'heard' });
    // Two linked fixes are not half the drive: against another phone's track, without the timing, it is refused.
    expect(judgeHeldRoute(ev, late, wrong, diary(late, true))).toMatchObject({ verdict: 'not-car', why: 'elsewhere' });
    // With nothing against it, the diary's word releases it (a late pick-up that was linked).
    expect(judgeHeldRoute(ev, late, [], diary(late, true))).toMatchObject({ verdict: 'car', why: 'heard' });
    expect(judgeHeldRoute(ev, late, [], diary(late, null))).toMatchObject({ verdict: 'not-car', why: 'mistimed' });
  });

  it('with no run in the log (pruned to rollups): refused only on another phone\'s track, and only if known not heard', () => {
    // The raw log is gone; the hourly rollups show the engine charging, so verdictOn cannot place a run.
    const hours = [0, 1, 2].map((k) => ({ hour_s: Math.floor(T0 / 3600) * 3600 + k * 3600, v_max: 14.1, n: 60 }));
    const ev = prepareEvidence([], hours, [], DEV, []);
    const mine = TODAY.mine();
    const facts = (said: boolean | null): HeldSessionFacts => ({ drivingFixes: mine.length, linkedDrivingFixes: null, diaryLinked: said });
    expect(judgeHeldRoute(ev, mine, TODAY.theirs(), facts(false))).toMatchObject({ verdict: 'not-car', why: 'elsewhere' });
    expect(judgeHeldRoute(ev, mine, TODAY.theirs(), facts(null))).toMatchObject({ verdict: 'pending', why: 'no-run' });
    expect(judgeHeldRoute(ev, mine, TODAY.theirs(), facts(true))).toMatchObject({ verdict: 'pending', why: 'no-run' });
    expect(judgeHeldRoute(ev, mine, [], facts(false))).toMatchObject({ verdict: 'pending', why: 'no-run' });
    // Counted (v27): below the share is known.
    expect(judgeHeldRoute(ev, mine, TODAY.theirs(), { drivingFixes: mine.length, linkedDrivingFixes: 0 }).verdict).toBe('not-car');
  });

  it('a release on timing waits until the log has gone past the run (its end may still move)', () => {
    const run = { from: T0, to: T0 + 1500 };
    const mine = track({ from: T0 + 150, driveTo: T0 + 1470, to: T0 + 1500 });
    // The log so far ends inside the run: the run's end is the last row, and a route stopping there "matches" it.
    expect(judgeHeldRoute(evOf([run], [T0 - 10], T0 - 7200, T0 + 1500), mine, [], NOT_HEARD(mine)))
      .toMatchObject({ verdict: 'pending', why: 'unsettled' });
    expect(judgeHeldRoute(evOf([run], [T0 - 10]), mine, [], NOT_HEARD(mine))).toMatchObject({ verdict: 'car', why: 'timing' });
  });

  it('a mistimed route on a log that has not gone past the run yet waits', () => {
    const run = { from: T0, to: T0 + 1500 };
    const mine = track({ from: T0 + 150, driveTo: T0 + 900 });                // stops driving 600 s before the engine stops
    expect(600).toBeGreaterThan(HELD_END_EARLY_S);
    expect(judgeHeldRoute(evOf([run], [T0 - 10], T0 - 7200, T0 + 1500), mine, [], NOT_HEARD(mine)).verdict).toBe('pending');
    expect(judgeHeldRoute(evOf([run], [T0 - 10]), mine, [], NOT_HEARD(mine))).toMatchObject({ verdict: 'not-car', why: 'mistimed' });
  });

  it('the thresholds the PR justifies', () => {
    expect(DIVERGED_M).toBe(1000);
    expect(HELD_START_LATE_S).toBe(300);
    expect(HELD_END_EARLY_S).toBe(420);
  });
});

/* ---- the database: holds, the repair, the read filter --------------------- */

async function seed(DB: Repo, runs: Run[], cranks: number[], opts: { log?: boolean } = {}) {
  await DB.setSyncWatermark('dq:detected', DEV, NOW_S);
  await DB.createVehicle({ id: VID, name: 'Synthetic Corolla' });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: VID, transport: 'ble', firmware: '0.46.0' });
  await DB.insertCranks(DEV, null, cranks.map((t, i) => ({
    seq: i + 1, uptimeMs: 1, epochS: t, vRest: 12.4, vMin: 9.8, iPeak: -500, durationMs: 900, rInt: 0.006, ccaEst: 560,
    tempC: 20, sampleCount: 4000, bucketMs: 0.256, vMax: 12.6, iMax: 1, iAtVmin: -500, tVminMs: 0, tIpeakMs: 0,
    tRecoverMs: 500, tCatchMs: null, prePoints: 900, flags: 0,
  })));
  if (opts.log === false) return;                                       // pruned to rollups (none here)
  await DB.insertSamples(DEV, boardLog(T0 - 7200, T0 + 10_800, runs)
    .map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps, tempC: 20, soc: null })));
}

/** The session's own end row in the diary, as lib/tripTracker writes it. */
async function diaryEnd(DB: Repo, atS: number, linked: boolean, code = 'trip.ended', extra = '') {
  await DB.insertPulledAppEvents([{
    id: `e48-${atS}-${code}`, epoch_ms: atS * 1000, category: 'trip', severity: 'info', code, message: 'Route recording ended',
    detail: `started_by=geofence confirmed=true minutes=30 driven_while_linked=${linked} engine_heard=false${extra}`,
    device_id: DEV, js_build: 80, firmware: '0.46.0',
  } as any]);
}

async function hold(DB: Repo, holds: Holds, fixes: readonly HeldFix[], session: { drivingFixes: number; linkedDrivingFixes: number } | null) {
  const id = holds.holdIdOf(DEV, fixes[0].epoch_s * 1000);
  for (const f of fixes) {
    await DB.recordHeldLocation(id, DEV, { epochS: f.epoch_s, lat: f.lat, lng: f.lng, accuracyM: f.accuracy_m, speedMps: f.speed_mps });
  }
  await DB.closeRouteHold(id, fixes[fixes.length - 1].epoch_s + 5, null, session);
  return id;
}

async function stored(DB: Repo, fixes: readonly HeldFix[]) {
  for (const f of fixes) await DB.recordLocation(DEV, { epochS: f.epoch_s, lat: f.lat, lng: f.lng, accuracyM: f.accuracy_m, speedMps: f.speed_mps });
}

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW_S * 1000); });
afterEach(() => nowSpy.mockRestore());

describe('a new hold, decided by the rule', () => {
  it('today\'s case: not the car\'s - nothing copied under the board, nothing pushed', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => NOW_S * 1000 });
    const { DB, holds, sync } = load(cloud);
    await seed(DB, [TODAY.run], [TODAY.crank]);
    await stored(DB, TODAY.theirs());                                   // the Corolla's phone's engine session
    const mine = TODAY.mine();
    const id = await hold(DB, holds, mine, { drivingFixes: 300, linkedDrivingFixes: 0 });
    expect(await holds.resolveRouteHolds(DEV)).toEqual([{ id, verdict: 'not-car', fixes: mine.length }]);
    const h = (await DB.getRouteHold(id))!;
    expect(h.reason).toMatch(/^not this car's: another phone with this car was somewhere else/);
    expect(h).toMatchObject({ driving_fixes: 300, linked_driving_fixes: 0 });
    expect((await DB.listLocations(DEV, 0, 2e9)).length).toBe(TODAY.theirs().length);
    await sync.syncToCloud();
    expect(cloud.rows('location_points').length).toBe(TODAY.theirs().length);
  });

  it('a normal drive the phone did not hear: released and pushed; one it heard (a late pick-up): released too', async () => {
    const { DB, holds } = load();
    const run = { from: T0, to: T0 + 1500 };
    await seed(DB, [run], [T0 - 10]);
    const normal = track({ from: T0 + 150, driveTo: T0 + 1470, to: T0 + 1500 });
    const a = await hold(DB, holds, normal, { drivingFixes: 260, linkedDrivingFixes: 0 });
    expect(await holds.resolveRouteHolds(DEV)).toEqual([{ id: a, verdict: 'car', fixes: normal.length }]);
    expect((await DB.getRouteHold(a))!.reason).toMatch(/drove when the board's engine ran/);
    expect((await DB.listLocations(DEV, 0, 2e9)).length).toBe(normal.length);
  });
});

/** The pre-E48 release: a hold copied into location_points on the log's word alone. */
async function releasedTheOldWay(DB: Repo, holds: Holds, fixes: readonly HeldFix[], closeAt?: number) {
  const id = holds.holdIdOf(DEV, fixes[0].epoch_s * 1000);
  for (const f of fixes) {
    await DB.recordHeldLocation(id, DEV, { epochS: f.epoch_s, lat: f.lat, lng: f.lng, accuracyM: f.accuracy_m, speedMps: f.speed_mps });
  }
  await DB.closeRouteHold(id, closeAt ?? fixes[fixes.length - 1].epoch_s + 5);   // a pre-v27 close: no link counts
  await DB.releaseRouteHold(id, holds.LOG_RELEASE_REASON);
  return id;
}

describe('the repair: a route released before E48 on the log\'s word alone is judged once more', () => {
  it('today\'s route: revoked, its rows kept, hidden fix by fix on this phone, the annotation pushed, and hidden on a second phone too', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => NOW_S * 1000 });
    const { DB, holds, sync } = load(cloud);
    await seed(DB, [TODAY.run], [TODAY.crank]);
    const theirs = TODAY.theirs();
    // Interleaved under the board, as both phones pushed and pulled them. One second is shared: the other phone's fix
    // was stored first there (INSERT OR IGNORE kept it), and it must stay.
    const mine = TODAY.mine().map((f) => (f.epoch_s === T0 + 980 ? { ...f, epoch_s: T0 + 982 } : f));
    await stored(DB, theirs);
    const id = await releasedTheOldWay(DB, holds, mine);
    expect((await DB.getRouteHold(id))!.verdict).toBe('car');
    const before = await DB.listLocations(DEV, 0, 2e9);
    expect((await holds.attributedLocations(DEV, T0 - 600, T0 + 4000)).fixes.length).toBe(before.length);   // the bug

    const d = await holds.resolveRouteHolds(DEV);
    expect(d).toEqual([{ id, verdict: 'not-car', fixes: mine.length, revoked: true }]);
    const h = (await DB.getRouteHold(id))!;
    expect(h.verdict).toBe('not-car');
    expect(h.reason).toMatch(/^revoked: not this car's/);
    // Nothing deleted: every row is still there, held and copied.
    expect(await DB.listLocations(DEV, 0, 2e9)).toEqual(before);
    expect((await DB.listHeldFixes(id)).length).toBe(mine.length);
    expect(before.length).toBe(mine.length - 1 + theirs.length);
    // Shown: exactly the other phone's route.
    const shown = await holds.attributedLocations(DEV, T0 - 600, T0 + 4000);
    expect(shown.fixes.map((f) => f.epoch_s)).toEqual(theirs.map((f) => f.epoch_s));
    expect(shown.excluded).toEqual([expect.objectContaining({ why: 'another-car', fixes: mine.length - 1 })]);
    // The record every phone reads.
    const ann = (await DB.listAnnotations(DEV)).find((a) => (a.kind as string) === ROUTE_REFUSAL_KIND)!;
    expect(ann).toMatchObject({ source: 'detector', detector: ROUTE_REFUSAL_DETECTOR, retracted_at: null, from_s: mine[0].epoch_s });
    expect((ann.params!.fixes as number[][]).length).toBe(mine.length);
    // No position in it (E48 review): each fix is [second, fixKey], two integers.
    expect((ann.params!.fixes as number[][]).every((f) => f.length === 2 && f.every(Number.isInteger))).toBe(true);
    expect(JSON.stringify(ann.params)).not.toMatch(/\d\.\d/);
    // Final: judged no more.
    expect(await holds.resolveRouteHolds(DEV)).toEqual([]);

    await sync.syncToCloud();
    const up = cloud.rows('data_annotations').filter((r) => r.kind === ROUTE_REFUSAL_KIND);
    expect(up).toHaveLength(1);
    expect(cloud.rows('location_points').map((r) => r.epoch_s).sort((a, b) => a - b)).toEqual(theirs.map((f) => f.epoch_s));

    // The other phone (the Corolla's driver): it has both routes under the board, as the cloud did, and pulls the
    // annotation.
    const other = load(null);
    await seed(other.DB, [TODAY.run], [TODAY.crank]);
    // Its own fix stands at the shared second (recordLocation replaces; the pull would have kept it too).
    await stored(other.DB, mine);
    await stored(other.DB, theirs);
    expect((await other.holds.attributedLocations(DEV, T0 - 600, T0 + 4000)).fixes.length).toBe(before.length);
    expect(await other.DB.insertPulledAnnotations(up)).toBe(1);
    expect((await other.holds.attributedLocations(DEV, T0 - 600, T0 + 4000)).fixes.map((f) => f.epoch_s))
      .toEqual(theirs.map((f) => f.epoch_s));
  });

  it('a right route released the old way stays the car\'s; one its diary says was heard stays even beside a wrong one', async () => {
    const { DB, holds } = load();
    const run = { from: T0, to: T0 + 1500 };
    await seed(DB, [run], [T0 - 10]);
    const right = track({ from: T0 + 160, driveTo: T0 + 1400, to: T0 + 1500 });
    const a = await releasedTheOldWay(DB, holds, right);
    expect(await holds.resolveRouteHolds(DEV)).toEqual([]);
    expect((await DB.getRouteHold(a))!).toMatchObject({ verdict: 'car' });
    expect((await DB.getRouteHold(a))!.reason).toMatch(/drove when the board's engine ran/);
    expect((await holds.attributedLocations(DEV, T0 - 600, T0 + 4000)).fixes.length).toBe(right.length);
  });

  it('heardFromDiary: only an unambiguous end row of this board\'s geofence session counts', () => {
    const { holds } = load();
    const h = { device_id: DEV, closed_at: T0 + 1000 };
    const row = (dt: number, dwl: boolean, extra = {}) => ({
      epoch_ms: (T0 + 1000 + dt) * 1000, code: 'trip.ended', device_id: DEV,
      detail: `started_by=geofence confirmed=true minutes=20 driven_while_linked=${dwl} engine_heard=false`, ...extra,
    });
    expect(holds.heardFromDiary(h, [row(1, true)])).toBe(true);
    expect(holds.heardFromDiary(h, [row(-2, false)])).toBe(false);
    expect(holds.heardFromDiary(h, [row(60, true)])).toBeNull();                         // not this session's end
    expect(holds.heardFromDiary(h, [row(1, true), row(2, false)])).toBeNull();          // ambiguous
    expect(holds.heardFromDiary(h, [row(1, true, { device_id: 'other' })])).toBeNull();
    expect(holds.heardFromDiary(h, [{ ...row(1, true), detail: 'started_by=engine driven_while_linked=true' }])).toBeNull();
    expect(holds.heardFromDiary({ device_id: DEV, closed_at: null }, [row(0, true)])).toBeNull();
    // E48 review: a left-without-the-car row saying "linked" is unknown (two linked fixes passing the parked car);
    // saying "not linked" it is as good as any.
    expect(holds.heardFromDiary(h, [row(1, true, { code: 'trip.left_without_car' })])).toBeNull();
    expect(holds.heardFromDiary(h, [{ ...row(1, true), detail: `${row(1, true).detail} live_hint=left_without_car` }])).toBeNull();
    expect(holds.heardFromDiary(h, [row(1, false, { code: 'trip.left_without_car' })])).toBe(false);
    expect(holds.heardFromDiary(h, [row(1, true, { code: 'trip.left_without_car' }), row(2, true)])).toBeNull();
  });

  it('after the raw log is pruned: a release its diary says was not linked is still revoked on the other phone\'s track', async () => {
    const { DB, holds } = load();
    await seed(DB, [TODAY.run], [TODAY.crank], { log: false });
    const mine = TODAY.mine();
    await stored(DB, TODAY.theirs());
    const id = await releasedTheOldWay(DB, holds, mine);
    // No diary row: unknown - left as it was.
    expect(await holds.resolveRouteHolds(DEV)).toEqual([]);
    expect((await DB.getRouteHold(id))!.verdict).toBe('car');
    // Its session's own end row: driven_while_linked=false.
    await diaryEnd(DB, mine[mine.length - 1].epoch_s + 5, false);
    expect(await holds.resolveRouteHolds(DEV)).toEqual([{ id, verdict: 'not-car', fixes: mine.length, revoked: true }]);
    expect((await DB.getRouteHold(id))!.reason).toMatch(/^revoked: not this car's: another phone/);
    expect((await holds.attributedLocations(DEV, T0 - 600, T0 + 4000)).fixes.map((f) => f.epoch_s))
      .toEqual(TODAY.theirs().map((f) => f.epoch_s));
  });

  it('a right release with no diary row, beside another phone\'s wrong route, is not revoked: its timing matches the run', async () => {
    const { DB, holds } = load();
    const run = { from: T0, to: T0 + 1500 };
    await seed(DB, [run], [T0 - 10]);
    const right = track({ from: T0 + 160, driveTo: T0 + 1400, to: T0 + 1500 });
    // Another phone's route, released the old way on that phone and pulled here: kilometres away the whole time.
    // (Two seconds off this phone's fixes: one fix per board and second is stored.)
    const wrong = track({ from: T0 + 102, driveTo: T0 + 1502, start: { lat: HOME.lat - 0.06, lng: HOME.lng }, bearingDeg: 0 });
    await stored(DB, wrong);
    const id = await releasedTheOldWay(DB, holds, right);
    expect(await holds.resolveRouteHolds(DEV)).toEqual([]);
    expect((await DB.getRouteHold(id))!).toMatchObject({ verdict: 'car', reason: holds.LOG_RELEASE_REASON });
    expect((await DB.listAnnotations(DEV)).filter((a) => (a.kind as string) === ROUTE_REFUSAL_KIND)).toEqual([]);
    const shown = new Set((await holds.attributedLocations(DEV, T0 - 600, T0 + 4000)).fixes.map((f) => `${f.epoch_s}:${f.lat}`));
    expect(right.every((f) => shown.has(`${f.epoch_s}:${f.lat}`))).toBe(true);
  });

  it('a hold the board was heard on live is never re-judged', async () => {
    const { DB, holds } = load();
    await seed(DB, [TODAY.run], [TODAY.crank]);
    const mine = TODAY.mine();
    const id = holds.holdIdOf(DEV, mine[0].epoch_s * 1000);
    for (const f of mine) await DB.recordHeldLocation(id, DEV, { epochS: f.epoch_s, lat: f.lat, lng: f.lng, accuracyM: 5, speedMps: f.speed_mps });
    await holds.releaseHold(id, DEV, "the board's engine was heard during the route");
    await stored(DB, TODAY.theirs());
    expect(await holds.resolveRouteHolds(DEV)).toEqual([]);
    expect((await DB.getRouteHold(id))!.verdict).toBe('car');
  });
});

describe('the route-refusal annotation', () => {
  it('hides exactly the fixes it names: another phone\'s fix in the same second stays', () => {
    const fixes = [
      { epoch_s: T0, lat: 40, lng: -100 }, { epoch_s: T0 + 1, lat: 40.05, lng: -100 }, { epoch_s: T0 + 1, lat: 40, lng: -100.0001 },
    ].map((f) => ({ ...f, accuracy_m: 5, speed_mps: 15 }));
    const ann = {
      id: `${DEV}:${ROUTE_REFUSAL_KIND}:${T0 + 1}`, device_id: DEV, kind: ROUTE_REFUSAL_KIND as any, from_s: T0 + 1, to_s: T0 + 1,
      source: 'detector' as const, detector: ROUTE_REFUSAL_DETECTOR, detector_version: 1,
      params: { fixes: [[T0 + 1, fixKey(40.05, -100)]] }, note: null, retracted_at: null, created_at: T0, updated_at: T0,
    };
    const log = boardLog(T0 - 3600, T0 + 3600, [{ from: T0 - 100, to: T0 + 600 }]);
    const r = attributeFixes(DEV, fixes, log, [], { annotations: [ann] });
    expect(r.kept.map((f) => f.lat)).toEqual([40, 40]);
    expect(r.excluded).toEqual([{ why: 'another-car', fromS: T0 + 1, toS: T0 + 1, fixes: 1 }]);
    // Retracted by the owner: shown again. Another board's: ignored.
    expect(attributeFixes(DEV, fixes, log, [], { annotations: [{ ...ann, retracted_at: T0 }] }).kept).toHaveLength(3);
    expect(attributeFixes(DEV, fixes, log, [], { annotations: [{ ...ann, device_id: 'x' }] }).kept).toHaveLength(3);
  });

  it('is written only in its own shape, and never rewrites one that exists (an owner\'s retraction stands)', async () => {
    const { DB } = load();
    const a = {
      id: `${DEV}:${ROUTE_REFUSAL_KIND}:${T0}`, device_id: DEV, kind: ROUTE_REFUSAL_KIND as any, from_s: T0, to_s: T0 + 10,
      source: 'detector' as const, detector: ROUTE_REFUSAL_DETECTOR, detector_version: 1,
      params: { fixes: [[T0, fixKey(40, -100)]] }, note: null, retracted_at: null, created_at: T0, updated_at: T0,
    };
    await expect(DB.insertRouteRefusal({ ...a, id: 'wrong' })).rejects.toThrow();
    // Never a position (E48 review).
    await expect(DB.insertRouteRefusal({ ...a, params: { fixes: [[T0, 40, -100]] } })).rejects.toThrow();
    await expect(DB.insertRouteRefusal({ ...a, params: { fixes: [[T0, 40.5]] } })).rejects.toThrow();
    await expect(DB.insertRouteRefusal({ ...a, kind: 'BENCH' })).rejects.toThrow();
    await expect(DB.insertRouteRefusal({ ...a, params: { fixes: [] } })).rejects.toThrow();
    expect(await DB.insertRouteRefusal(a)).toBe(true);
    await DB.retractAnnotation(a.id, T0 + 5);
    expect(await DB.insertRouteRefusal({ ...a, updated_at: T0 + 9 })).toBe(false);
    expect((await DB.listAnnotations(DEV, { includeRetracted: true }))[0].retracted_at).toBe(T0 + 5);
    // Every data-quality reader ignores it: it is not a data-quality kind.
    const { isDqKind } = require('../src/domain/dataQuality') as typeof import('../src/domain/dataQuality');
    expect(isDqKind(ROUTE_REFUSAL_KIND)).toBe(false);
  });
});

describe('a window refusal: every fix in a span where two phones\' fixes cannot be told apart (E48 review)', () => {
  it('pulled from the cloud as an analysis row, it hides every fix in its window - the car\'s own too - and nothing outside', async () => {
    const { DB, holds } = load();
    const run = { from: T0, to: T0 + 1500 };
    await seed(DB, [run], [T0 - 10]);
    const real = track({ from: T0 + 150, driveTo: T0 + 1470, to: T0 + 1500 });
    const wrong = track({ from: T0 + 302, driveTo: T0 + 1102, start: { lat: HOME.lat - 0.06, lng: HOME.lng }, bearingDeg: 0 });
    await stored(DB, real);
    await stored(DB, wrong);
    const from = wrong[0].epoch_s, to = wrong[wrong.length - 1].epoch_s;
    expect(await DB.insertPulledAnnotations([{
      id: `${DEV}:${ROUTE_REFUSAL_KIND}:${from}`, device_id: DEV, kind: ROUTE_REFUSAL_KIND, from_s: from, to_s: to,
      source: 'analysis', detector: null, detector_version: 1, params: { window: true },
      note: 'Another car\'s route interleaved with this one, stored before holds existed', retracted_at: null, created_at: NOW_S, updated_at: NOW_S,
    }])).toBe(1);
    const shown = await holds.attributedLocations(DEV, T0 - 600, T0 + 4000);
    expect(shown.fixes.every((f) => f.epoch_s < from || f.epoch_s > to)).toBe(true);
    expect(shown.fixes.map((f) => f.epoch_s)).toEqual(real.filter((f) => f.epoch_s < from || f.epoch_s > to).map((f) => f.epoch_s));
    expect(shown.excluded).toEqual([expect.objectContaining({ why: 'another-car' })]);
  });
});

describe('a failed read shows no route, never another car\'s (E48 review)', () => {
  it('attributedLocations: no fixes and `failed` when the annotations cannot be read; resolveRouteHolds makes no pass', async () => {
    const { DB, holds } = load();
    await seed(DB, [TODAY.run], [TODAY.crank]);
    await stored(DB, TODAY.theirs());
    const id = await releasedTheOldWay(DB, holds, TODAY.mine());
    jest.spyOn(DB, 'listAnnotations').mockRejectedValue(new Error('disk'));
    expect(await holds.attributedLocations(DEV, T0 - 600, T0 + 4000)).toEqual({ fixes: [], excluded: [], failed: true });
    expect(await holds.resolveRouteHolds(DEV)).toEqual([]);
    expect((await DB.getRouteHold(id))!.verdict).toBe('car');
  });

  it('the push sends nothing and keeps its mark, so the fixes are offered again', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => NOW_S * 1000 });
    const { DB, sync } = load(cloud);
    await seed(DB, [TODAY.run], [TODAY.crank]);
    await stored(DB, TODAY.theirs());
    const spy = jest.spyOn(DB, 'listRollups').mockRejectedValue(new Error('disk'));
    await sync.syncToCloud();
    expect(cloud.rows('location_points')).toHaveLength(0);
    spy.mockRestore();
    await sync.syncToCloud();
    expect(cloud.rows('location_points')).toHaveLength(TODAY.theirs().length);
  });
});

describe('the export: a route refusal never puts a drive in an archive the routes were not chosen for (E48 review)', () => {
  async function exportOf(sel: any) {
    let exp!: typeof import('../src/lib/export'); let DB!: Repo; let holds!: Holds;
    jest.isolateModules(() => {
      jest.doMock('../src/lib/supabase', () => supabaseModule(null));
      jest.doMock('../src/state/store', () => ({ useApp: { getState: () => ({ transport: null, activeDeviceId: null }) } }));
      DB = require('../src/db'); holds = require('../src/lib/routeHolds'); exp = require('../src/lib/export');
    });
    await seed(DB, [TODAY.run], [TODAY.crank]);
    await stored(DB, TODAY.theirs());
    await releasedTheOldWay(DB, holds, TODAY.mine());
    expect(await holds.resolveRouteHolds(DEV)).toHaveLength(1);
    const { buildExport } = require('../src/domain/exportBuilder') as typeof import('../src/domain/exportBuilder');
    const entries = buildExport(sel, await exp.gatherExportInput(sel, 'test'));
    return entries.map((e) => ({ name: e.name, text: Buffer.from(e.data).toString('utf8') }));
  }
  const coordinates = (text: string) => [...TODAY.mine(), ...TODAY.theirs()].slice(0, 400)
    .filter((f) => text.includes(f.lat.toFixed(5)) || text.includes(f.lng.toFixed(5)));

  it('the default export (routes off): no refusal row and no coordinate anywhere in the archive', async () => {
    const { DEFAULT_SELECTION } = require('../src/domain/exportSelection') as typeof import('../src/domain/exportSelection');
    expect(DEFAULT_SELECTION.kinds).not.toContain('locations');
    const files = await exportOf(DEFAULT_SELECTION);
    expect(files.some((f) => f.name.startsWith('locations/'))).toBe(false);
    const ann = files.find((f) => f.name === 'annotations.csv');
    expect(ann?.text ?? '').not.toContain(`,${ROUTE_REFUSAL_KIND},`);
    for (const f of files) expect(coordinates(f.text)).toEqual([]);
  });

  it('with the routes chosen: the row is there with a fix count, never the fix list', async () => {
    const { DEFAULT_SELECTION } = require('../src/domain/exportSelection') as typeof import('../src/domain/exportSelection');
    const files = await exportOf({ ...DEFAULT_SELECTION, kinds: [...DEFAULT_SELECTION.kinds, 'locations'] });
    const ann = files.find((f) => f.name === 'annotations.csv')!;
    const line = ann.text.split('\n').find((l) => l.includes(ROUTE_REFUSAL_KIND))!;
    expect(line).toContain(`""fixes_count"":${TODAY.mine().length}`);
    expect(line).not.toContain('""fixes""');
    // The refused route is not in the routes either; the other phone's is.
    const csv = files.find((f) => /^locations\/.*\.csv$/.test(f.name))!;
    expect(csv.text.split('\n').slice(1).filter(Boolean).map((r) => Number(r.split(',')[1])))
      .toEqual(TODAY.theirs().map((f) => f.epoch_s));
  });
});

describe('the Drives list reads no fixes, so it can never show another car\'s route', () => {
  it.each(['src/lib/tripsData.ts', 'src/app/(tabs)/trips.tsx'])('%s', (file) => {
    const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    expect(src).not.toMatch(/listLocations|attributedLocations|location_points|RouteMap/);
  });
});
