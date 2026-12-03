/**
 * E45 through the real database, the push and the export, on frozen production rows
 * (__tests__/fixtures/routeAttribution_2026-11-20.json).
 *
 * A session that began at a car's geofence and has not heard that board's engine HOLDS its fixes (route_holds,
 * local schema v26): nothing shows them, nothing uploads them. When the board's own log covers the window the hold is
 * decided - the engine ran across it: the fixes become the board's route and go up; the car sat parked: not the car's,
 * for good (kept on the phone, never shown, never uploaded). Fixes already stored (the cloud's 11 ghost Corolla
 * sessions, a phone still on an older build) are left out on read and on the push by the same rule. Nothing is
 * deleted anywhere.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import fx from './fixtures/routeAttribution_2026-11-20.json';
import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { KNOWN_NOT_THIS_CAR } from '../src/domain/routeAttribution';
import { buildExport } from '../src/domain/exportBuilder';

type Sync = typeof import('../src/lib/sync');
type Repo = typeof import('../src/db');
type Holds = typeof import('../src/lib/routeHolds');
type Export = typeof import('../src/lib/export');

function load(cloud: FakeSupabase | null): { sync: Sync; DB: Repo; holds: Holds; exp: Export } {
  let sync!: Sync; let DB!: Repo; let holds!: Holds; let exp!: Export;
  jest.isolateModules(() => {
    jest.doMock('../src/lib/supabase', () => supabaseModule(cloud));
    jest.doMock('../src/state/store', () => ({
      useApp: { getState: () => ({ transport: null, activeDeviceId: null }) },
    }));
    DB = require('../src/db');
    sync = require('../src/lib/sync');
    holds = require('../src/lib/routeHolds');
    exp = require('../src/lib/export');
  });
  return { sync, DB, holds, exp };
}

const OWNER = 'owner-1';
const COROLLA = '1c8f5733ce4a';
const VID = 'a948a1f9-1ff7-4514-92c9-98aa97af9d71';
const board = (fx.boards as any)[COROLLA] as { fixes: number[][]; log: number[][] };
/** 11-18 14:24-15:37Z: 784 fixes in the database, the board at 12.44-12.47 V throughout. */
const GHOST = KNOWN_NOT_THIS_CAR[COROLLA][8];
/** 11-19 14:11-14:38Z: a real Corolla drive, the board charging at up to 14.07 V. */
const REAL: [number, number] = [1795097485, 1795099113];
const NOW_S = 1795200000;

const fixesIn = ([a, b]: readonly [number, number]) => board.fixes.filter(([e]) => e >= a && e <= b);
const logIn = (a: number, b: number) => board.log.filter(([e]) => e >= a && e <= b)
  .map(([e, v, amps]) => ({ epochS: e, volts: v, amps, tempC: 20, soc: null }));

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW_S * 1000); });
afterEach(() => nowSpy.mockRestore());

async function seedCorolla(DB: Repo, opts: { detectorsRanTo?: number } = {}) {
  // R-FINAL: a hold is released only once the board's data-quality detectors have judged its window
  // (src/lib/dq's mark); here they have run up to "now" unless a test says otherwise.
  await DB.setSyncWatermark('dq:detected', COROLLA, opts.detectorsRanTo ?? NOW_S);
  await DB.createVehicle({ id: VID, name: 'Silverback Corolla' });
  await DB.upsertDevice({ device_id: COROLLA, vehicle_id: VID, transport: 'ble', firmware: '0.46.0' });
  const starts = (fx.starts as any)[COROLLA] as number[];
  await DB.insertCranks(COROLLA, null, starts.map((t, i) => ({
    seq: i + 1, uptimeMs: 1, epochS: t, vRest: 12.3, vMin: 9.6, iPeak: -600, durationMs: 900, rInt: 0.006, ccaEst: 560,
    tempC: 25, sampleCount: 4000, bucketMs: 0.256, vMax: 12.6, iMax: 1, iAtVmin: -600, tVminMs: 0, tIpeakMs: 0,
    tRecoverMs: 500, tCatchMs: null, prePoints: 900, flags: 0,
  })));
}

/** The tracker's writes for a geofence session that never heard the board (lib/tripTracker record + settleHold). */
async function heldSession(DB: Repo, holds: Holds, w: readonly [number, number]) {
  const id = holds.holdIdOf(COROLLA, w[0] * 1000);
  for (const [e, lat, lng] of fixesIn(w)) await DB.recordHeldLocation(id, COROLLA, { epochS: e, lat, lng, accuracyM: 5 });
  await DB.closeRouteHold(id, w[1] + 300);
  return id;
}

describe('a held route, decided by the board\'s own log', () => {
  it('Chris\'s case (11-18 14:24Z): held, never under the board, never uploaded; the board\'s rows arrive -> not the car\'s, for good', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => NOW_S * 1000 });
    const { sync, DB, holds } = load(cloud);
    await seedCorolla(DB);
    const id = await heldSession(DB, holds, GHOST);
    const n = fixesIn(GHOST).length;
    expect(n).toBeGreaterThan(50);

    // The board's rows for the window have not synced yet: pending, nothing shown, nothing pushed.
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([]);
    expect((await DB.getRouteHold(id))!.verdict).toBe('pending');
    expect(await DB.listLocations(COROLLA, 0, 2e9)).toEqual([]);
    await sync.syncToCloud();
    expect(cloud.rows('location_points')).toEqual([]);

    // They arrive: 12.44-12.47 V, never charging, logged every minute.
    await DB.insertSamples(COROLLA, logIn(GHOST[0] - 1800, GHOST[1] + 1800));
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([{ id, verdict: 'not-car', fixes: n }]);
    const h = (await DB.getRouteHold(id))!;
    expect(h).toMatchObject({ verdict: 'not-car', fixes: n });       // kept, not deleted
    expect(h.reason).toMatch(/parked through the whole route/);
    expect(await DB.listLocations(COROLLA, 0, 2e9)).toEqual([]);
    await sync.syncToCloud();
    expect(cloud.rows('location_points')).toEqual([]);
    // Final: a later pass changes nothing.
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([]);
  });

  it('a real Corolla drive the phone never heard the board on (11-19 14:11Z): held until the board\'s rows show the engine, then the car\'s route, pushed', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => NOW_S * 1000 });
    const { sync, DB, holds } = load(cloud);
    await seedCorolla(DB);
    // A later fix already went up, so the push mark is past this drive: the release has to lower it.
    await DB.recordLocation(COROLLA, { epochS: REAL[1] + 200_000, lat: 32.99, lng: -96.6 });
    await DB.insertSamples(COROLLA, logIn(REAL[1] + 199_000, REAL[1] + 201_000));
    await sync.syncToCloud();
    expect(cloud.rows('location_points')).toHaveLength(1);
    // The first sign-in's sync resets this phone's marks (sync_state is per account); the detectors' mark with them.
    await DB.setSyncWatermark('dq:detected', COROLLA, NOW_S);

    const id = await heldSession(DB, holds, REAL);
    const n = fixesIn(REAL).length;
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([]);           // no board rows yet
    await DB.insertSamples(COROLLA, logIn(REAL[0] - 1800, REAL[1] + 1800));
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([{ id, verdict: 'car', fixes: n }]);
    expect((await DB.listLocations(COROLLA, REAL[0], REAL[1])).map((f) => f.epoch_s)).toEqual(fixesIn(REAL).map(([e]) => e));
    await sync.syncToCloud();
    const up = cloud.rows('location_points').filter((r) => r.epoch_s >= REAL[0] && r.epoch_s <= REAL[1]);
    expect(up).toHaveLength(n);
    expect(up.every((r) => r.device_id === COROLLA && r.owner_id === OWNER)).toBe(true);
  });

  it('an abandoned hold (the session never closed it) is decided once no session could still be running', async () => {
    const { DB, holds } = load(null);
    await seedCorolla(DB);
    const id = holds.holdIdOf(COROLLA, GHOST[0] * 1000);
    for (const [e, lat, lng] of fixesIn(GHOST)) await DB.recordHeldLocation(id, COROLLA, { epochS: e, lat, lng });
    await DB.insertSamples(COROLLA, logIn(GHOST[0] - 1800, GHOST[1] + 1800));
    nowSpy.mockReturnValue((GHOST[1] + 600) * 1000);
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([]);           // could still be recording
    nowSpy.mockReturnValue((GHOST[1] + holds.ABANDONED_HOLD_S + 1) * 1000);
    expect((await holds.resolveRouteHolds(COROLLA)).map((d) => d.verdict)).toEqual(['not-car']);
  });
});

describe('R-A1 review: nothing live is final, and a verdict follows its evidence', () => {
  // E48: the route is the whole drive here. The hint still decides nothing; what releases it is the board's log AND
  // this phone's route matching the engine run (judgeHeldRoute) - a two-minute stub of a 27-minute run no longer
  // does on the log's word alone (e48RouteAttribution.test.ts).
  it('a hold closed with the live "left without the car" hint, whose board log shows the engine: released, the hint in the diary only', async () => {
    const { DB, holds } = load(null);
    await seedCorolla(DB);
    const id = holds.holdIdOf(COROLLA, REAL[0] * 1000);
    for (const [e, lat, lng] of fixesIn(REAL)) await DB.recordHeldLocation(id, COROLLA, { epochS: e, lat, lng, accuracyM: 5 });
    await DB.closeRouteHold(id, REAL[1] + 10, holds.liveHint('left without the car? the board said its engine was not running while the phone drove'));
    await DB.insertSamples(COROLLA, logIn(REAL[0] - 1800, REAL[1] + 1800));
    expect((await holds.resolveRouteHolds(COROLLA)).map((d) => d.verdict)).toEqual(['car']);
    expect((await DB.listLocations(COROLLA, REAL[0], REAL[1])).length).toBe(fixesIn(REAL).length);
  });

  it('stale-clock rows over a real drive: its crank record keeps it pending (never "not the car\'s"); a CLOCK_SHIFTED annotation then makes it the car\'s', async () => {
    const { DB, holds } = load(null);
    await seedCorolla(DB);
    const night = (fx as any).corollaNight_20261119.log as number[][];
    const { engineRuns, prepareEvidence } = require('../src/domain/routeAttribution') as typeof import('../src/domain/routeAttribution');
    const run = engineRuns(night.map(([e, v, a]) => ({ epoch_s: e, volts: v, amps: a })))
      .find((r) => r.fromS >= Date.UTC(2026, 10, 19, 21, 50) / 1000)!;
    // The reviewer's synthetic on the real 21:56Z drive: boot 10 min before, stamped 40 min behind until SetTime.
    const B = run.fromS - 600, P = 1800, OFF = 2400, C = run.toS + OFF + 900;
    const stale = night.filter(([e]) => e < B - P || e >= B)
      .map(([e, v, a]) => ({ epochS: e >= B && e < C ? e - OFF : e, volts: v, amps: a, tempC: 20, soc: null }));
    await DB.insertSamples(COROLLA, stale);
    const shiftAnn = {
      id: `${COROLLA}:CLOCK_SHIFTED:${B - OFF}`, device_id: COROLLA, kind: 'CLOCK_SHIFTED' as const, from_s: B - OFF, to_s: C - OFF - 1,
      source: 'detector' as const, detector: 'detectClock', detector_version: 1, params: { offset_s: OFF }, note: null,
      retracted_at: null, created_at: NOW_S, updated_at: NOW_S,
    };
    // E48: a held route is released only as the drive's own - driving (330 m every 30 s) from a minute after the
    // engine run's start, as the re-timed log will show it, to its end.
    const retimed = prepareEvidence(stale.map((r) => ({ epoch_s: r.epochS, volts: r.volts, amps: r.amps })), [], [shiftAnn], COROLLA)
      .runs.find((r) => Math.abs(r.toS - run.toS) <= 60)!;
    const id = holds.holdIdOf(COROLLA, (retimed.fromS + 60) * 1000);
    for (let t = retimed.fromS + 60; t <= retimed.toS; t += 30) {
      await DB.recordHeldLocation(id, COROLLA, { epochS: t, lat: 33 + (t - retimed.fromS) / 30 * 0.003, lng: -96.6, accuracyM: 5 });
    }
    await DB.closeRouteHold(id, run.toS + 300);
    // R-FINAL: the drive's own start (crank_events, 21:56Z) is in the window, so the stale rows that look parked
    // there cannot make it "not the car's" - it waits.
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([]);
    expect((await DB.getRouteHold(id))!.verdict).toBe('pending');
    await DB.upsertAnnotation(shiftAnn);
    expect((await holds.resolveRouteHolds(COROLLA)).map((d) => d.verdict)).toEqual(['car']);
    expect((await DB.getRouteHold(id))!.verdict).toBe('car');
    expect((await DB.listLocations(COROLLA, run.fromS, run.toS)).length).toBeGreaterThan(20);
  });

  it('a "not the car\'s" whose window gains a row that no longer brackets it parked goes back to pending', async () => {
    const { DB, holds } = load(null);
    await seedCorolla(DB);
    const id = await heldSession(DB, holds, GHOST);
    await DB.insertSamples(COROLLA, logIn(GHOST[0] - 1800, GHOST[1] + 1800));
    expect((await holds.resolveRouteHolds(COROLLA)).map((d) => d.verdict)).toEqual(['not-car']);
    // A late charging row in the middle (an alternator blip under 2 min): no longer provably parked.
    await DB.insertSamples(COROLLA, [{ epochS: GHOST[0] + 1500, volts: 13.8, amps: 2, tempC: 20, soc: null }]);
    expect((await holds.resolveRouteHolds(COROLLA)).map((d) => d.verdict)).toEqual(['pending']);
    expect((await DB.getRouteHold(id))!.verdict).toBe('pending');
  });
});

describe('R-FINAL: a release is one-way, so it waits for the data-quality detectors', () => {
  it('the routes module and the dq runner name the same mark', () => {
    const { holds } = load(null);
    let dq!: typeof import('../src/lib/dq');
    jest.isolateModules(() => { dq = require('../src/lib/dq'); });
    expect(holds.DQ_MARK_SCOPE_ID).toBe(dq.DQ_MARK_SCOPE);
  });

  it('floor-stamped charging rows from a power-loss boot inside a held ghost window: pending until the detectors have run, then not the car\'s', async () => {
    const { DB, holds } = load(null);
    await seedCorolla(DB, { detectorsRanTo: GHOST[0] - 3600 });
    const id = await heldSession(DB, holds, GHOST);
    await DB.insertSamples(COROLLA, logIn(GHOST[0] - 1800, GHOST[1] + 1800));
    // A 0.46.x board after a power loss: 4 minutes of charging rows stamped from the stale clock floor, which falls
    // inside the parked window (the rows are really from a later drive).
    const FLOOR = GHOST[0] + 1200;
    const block = Array.from({ length: 25 }, (_, i) => ({ epochS: FLOOR + i * 10 + 5, volts: 14.05, amps: 12, tempC: 20, soc: null }));
    await DB.insertSamples(COROLLA, block);
    // On its face the window now holds an engine run - but the detectors have not judged it yet: no release.
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([]);
    expect((await DB.getRouteHold(id))!.verdict).toBe('pending');
    expect(await DB.listLocations(COROLLA, 0, 2e9)).toEqual([]);
    // detectClock places the block (an INTERLEAVED span over it: the rows' time is not their own) and the mark passes.
    await DB.upsertAnnotation({
      id: `${COROLLA}:INTERLEAVED:${FLOOR}`, device_id: COROLLA, kind: 'INTERLEAVED', from_s: FLOOR, to_s: FLOOR + 250,
      source: 'detector', detector: 'detectClock', detector_version: 2, params: null, note: null,
      retracted_at: null, created_at: NOW_S, updated_at: NOW_S,
    });
    await DB.setSyncWatermark('dq:detected', COROLLA, NOW_S);
    // The real rows still bracket it, but the left-out ones mean it cannot be called parked either.
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([]);
    expect((await DB.getRouteHold(id))!.verdict).toBe('pending');
    expect(await DB.listLocations(COROLLA, 0, 2e9)).toEqual([]);
  });

  it('log reads around a window are widened by the largest live clock shift (ce4a 11-10: 4,936 s)', () => {
    const { holds } = load(null);
    const a = (offset: unknown, retracted: number | null = null) => ({ id: 'x', device_id: COROLLA, kind: 'CLOCK_SHIFTED',
      from_s: 1, to_s: 2, source: 'detector', detector: 'detectClock', detector_version: 2, params: { offset_s: offset },
      note: null, retracted_at: retracted, created_at: 1, updated_at: 1 }) as any;
    expect(holds.maxClockShiftS([a(4936), a(-261), a(9999, 5), a('x')])).toBe(4936);
    expect(holds.maxClockShiftS([])).toBe(0);
  });

  it('a real drive held the same way is released as soon as the detectors have covered its window', async () => {
    const { DB, holds } = load(null);
    await seedCorolla(DB, { detectorsRanTo: REAL[1] });          // short of to_s + SESSION_GAP_S
    const id = await heldSession(DB, holds, REAL);
    await DB.insertSamples(COROLLA, logIn(REAL[0] - 1800, REAL[1] + 1800));
    expect(await holds.resolveRouteHolds(COROLLA)).toEqual([]);
    await DB.setSyncWatermark('dq:detected', COROLLA, REAL[1] + 600);
    expect((await holds.resolveRouteHolds(COROLLA)).map((d) => d.verdict)).toEqual(['car']);
    expect((await DB.getRouteHold(id))!.verdict).toBe('car');
  });
});

describe('fixes already stored: the cloud\'s ghosts, or a phone on an older build', () => {
  async function stored(DB: Repo) {
    await seedCorolla(DB);
    for (const [e, lat, lng] of [...fixesIn(GHOST), ...fixesIn(REAL)]) {
      await DB.recordLocation(COROLLA, { epochS: e, lat, lng, accuracyM: 5 });
    }
    await DB.insertSamples(COROLLA, logIn(GHOST[0] - 1800, GHOST[1] + 1800));
    await DB.insertSamples(COROLLA, logIn(REAL[0] - 1800, REAL[1] + 1800));
  }

  it('are not pushed under the board; the real drive is', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => NOW_S * 1000 });
    const { sync, DB } = load(cloud);
    await stored(DB);
    await sync.syncToCloud();
    const up = cloud.rows('location_points').map((r) => r.epoch_s).sort((a, b) => a - b);
    expect(up).toEqual(fixesIn(REAL).map(([e]) => e));
    // Not deleted on the phone either.
    expect((await DB.listLocations(COROLLA, 0, 2e9)).length).toBe(fixesIn(GHOST).length + fixesIn(REAL).length);
  });

  it('are not on the drive screen\'s read, nor in the export; the README says what was left out', async () => {
    const { DB, holds, exp } = load(null);
    await stored(DB);
    const shown = await holds.attributedLocations(COROLLA, 0, 2e9);
    expect(shown.fixes.map((f) => f.epoch_s)).toEqual(fixesIn(REAL).map(([e]) => e));
    expect(shown.excluded.map((x) => x.fixes)).toEqual([fixesIn(GHOST).length]);

    const sel = { vehicleIds: [VID], kinds: ['locations'] } as any;
    const entries = buildExport(sel, await exp.gatherExportInput(sel, 'test'));
    const csv = entries.find((e) => /^locations\/.*\.csv$/.test(e.name))!;
    const rows = Buffer.from(csv.data).toString('utf8').split('\n').slice(1).filter(Boolean);
    expect(rows.map((r) => Number(r.split(',')[1]))).toEqual(fixesIn(REAL).map(([e]) => e));
    const readme = Buffer.from(entries.find((e) => e.name === 'README.txt')!.data).toString('utf8');
    expect(readme).toContain(`${fixesIn(GHOST).length} stored fixes in 1 session are left out as not this car's`);
  });

  it('a phone that cannot read the board\'s context shows no route and says the read failed (E48 review: never another car\'s)', async () => {
    // Before E48 this showed every stored fix - the ghost session too, another car's route. A route refusal is now an
    // annotation, so a read error would draw exactly what the refusals hide; "No route recorded" is the honest failure.
    const { DB, holds } = load(null);
    await stored(DB);
    jest.spyOn(DB, 'listRollups').mockRejectedValueOnce(new Error('disk'));
    expect(await holds.attributedLocations(COROLLA, 0, 2e9)).toEqual({ fixes: [], excluded: [], failed: true });
    // The next read, which succeeds, shows the car's.
    expect((await holds.attributedLocations(COROLLA, 0, 2e9)).fixes.length).toBe(fixesIn(REAL).length);
  });
});

describe('boardEligibility from the database', () => {
  it('a car; a bench board on an active vehicle with no start; a retired board; a board this phone does not know', async () => {
    const { DB, holds } = load(null);
    await seedCorolla(DB);
    expect(await holds.boardEligibility(COROLLA)).toEqual({ eligible: true, why: 'car' });
    const bench = await DB.createVehicle({ name: 'Bat test' });
    await DB.upsertDevice({ device_id: '1c8f5733ce6a', vehicle_id: bench, transport: 'ble' });
    expect(await holds.boardEligibility('1c8f5733ce6a')).toEqual({ eligible: false, why: 'never-started' });
    const old = await DB.createVehicle({ name: 'LukesmobileN16' });
    await DB.upsertDevice({ device_id: '441d644f733a', vehicle_id: old, transport: 'ble' });
    await DB.insertCranks('441d644f733a', null, [{
      seq: 1, uptimeMs: 1, epochS: 1793000000, vRest: 12.5, vMin: 9.5, iPeak: -600, durationMs: 900, rInt: 0.006,
      ccaEst: 500, tempC: 20, sampleCount: 4000, bucketMs: 0.256, vMax: 12.6, iMax: 1, iAtVmin: -600, tVminMs: 0,
      tIpeakMs: 0, tRecoverMs: 500, tCatchMs: null, prePoints: 900, flags: 0,
    }]);
    expect((await holds.boardEligibility('441d644f733a')).eligible).toBe(true);
    await DB.archiveVehicle(old);
    expect(await holds.boardEligibility('441d644f733a')).toEqual({ eligible: false, why: 'retired' });
    expect(await holds.boardEligibility('aabbccddeeff')).toEqual({ eligible: null, why: 'unknown' });
    // The lead's rule: an engine run in the board's own log since its vehicle's battery went in also makes it a car.
    await DB.insertSamples('1c8f5733ce6a', Array.from({ length: 30 }, (_, i) => ({
      epochS: NOW_S - 7200 + i * 10, volts: 14.1, amps: 5, tempC: 20, soc: null })));
    expect(await holds.boardEligibility('1c8f5733ce6a')).toEqual({ eligible: true, why: 'car' });
    // The engine frame alone (startTracking) never needs a stored start; retired still refuses.
    expect(await holds.liveEligibility('aabbccddeeff')).toEqual({ eligible: null, why: 'unknown' });
    expect(await holds.liveEligibility('441d644f733a')).toEqual({ eligible: false, why: 'retired' });
  });
});
