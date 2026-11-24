/**
 * E43 end to end: the REAL store, transport, bleWatch and trip tracker, over a
 * fake iOS (test-utils/fakeBlePlx: CoreBluetooth with state preservation and
 * restoration, and the adapter's real cancel semantics) and a fake location
 * stack (test-utils/fakeLocation). Chris, 2026-11-15: "Can we have the mobile
 * app automatically reconnect to the monitor by itself in the background? ...
 * do whatever you need to so that these trips are properly recorded".
 *
 * ⚠️ THE FAILURE (the Silverback Corolla, 1c8f5733ce4a, drives #6-#14): no
 * link event, no connect attempt, no fix. Nothing woke the app, because no
 * connection request outlived it - every connect carried a 12 s timeout and
 * the central had no restore identifier. Scenario (a) fails on the code before
 * E43 at its first expectation: iOS has nothing to relaunch the app for.
 *
 * Each scenario in one sentence:
 *   (a)  terminated by iOS; the car comes in range; iOS relaunches the app; the
 *        link is adopted; the engine starts GPS; the park re-arms the geofence.
 *   (a2) the same with the app only suspended: the standing request completes.
 *   (b)  the standing request survives the foreground auto-connect, the
 *        reconnect loop and the geofence hook: one native connect, no cancel.
 *   (c)  the 2026-10-29 ghost link: an OS link no attempt owns is still
 *        released before connecting; an offered link that gives no reading is
 *        released the same way and the connect starts afresh.
 *   (d)  a night parked beside the phone: one parked link, let go within the
 *        designed bound, then no wake-ups until the phone moves.
 *   (e)  two phones: while the other phone holds the board's one slot the app
 *        waits without churning, and takes the board when it is let go.
 *   (g)  Developer Mode on a bench board while the car's request is open: the
 *        request yields (and a waiting automatic attempt gives way at once);
 *        nothing steals the link back; leaving Developer Mode re-arms it.
 *   (h)  a user session on another board during a recording drive: the route
 *        keeps recording on GPS, and the car's board is re-adopted after.
 *   (i)  the household handover: another phone holds the parked car; the car
 *        drives off with this phone inside; the geofence starts the route at
 *        once, nothing here gives up, and the board is taken when the other
 *        phone falls out of range.
 *   (j)  several cars: a standing request to each; the one that comes in range
 *        is linked, the others wait (suspended while linked, back up after).
 *   (k)  a household car this phone has never connected to: learned from its
 *        advertisement, and refused if it is not the board it was taken for.
 *   (m)  review R1: a relaunch that restored PENDING requests leaves no orphaned
 *        adapter request behind - the next request for that car still works.
 *   (n)  review R2: the car that came in range is adopted inside iOS's ~10 s
 *        background window whatever order iOS restores the peripherals in.
 *   (o)  review R3: the 15 min cap holds through key-on blips.
 *   (p)  re-review T1: nothing stays linked behind the login screen after sign-out.
 *   (q)  re-review T2: a deliberate Disconnect sticks, and what ends it.
 *   (r)  re-review T3: a link that completes just after a relaunch is adopted.
 *   (s)  final review: never the one to ask for Bluetooth - signed out, or on
 *        a fresh install, no BleManager is created and no scan runs.
 * (f), Live Diagnostics and Developer Mode on the linked board, is rendered in
 * bgReconnect.screens.test.tsx.
 *
 * Run under fake timers; every step advances the clock explicitly.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { createFakeIos, type FakeBoard, type FakeIos } from '../test-utils/fakeBlePlx';
import { createFakeLocation, HOME, offset, type FakeLocation } from '../test-utils/fakeLocation';
import { TFlag } from '../src/device/contract';

const CAR = '1c8f5733ce4a';
const PID = '6D73F774-1C8F-4733-8CE4-00000000CE4A';
const VEH = 'veh-silverback';
const LOCATION_TASK = 'batterybuddy-location';
const GEOFENCE_TASK = 'batterybuddy-geofence';

/**
 * The designed bound (domain/backgroundLink PARKED_REST_CAP_MS) - read when it
 * exists, so this file also runs against the code before E43 and fails there
 * on its assertions rather than on an import.
 */
let REST_CAP_MS = 15 * 60_000;
try { REST_CAP_MS = require('../src/domain/backgroundLink').PARKED_REST_CAP_MS; } catch { /* before E43 */ }

const parkedAt = (p: { lat: number; lng: number }) => JSON.stringify({ [CAR]: { epochS: 1_000, lat: p.lat, lng: p.lng, armed: true } });

async function settle(n = 40) { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); }
async function advance(ms: number, step = 500) {
  for (let t = 0; t < ms; t += step) { await jest.advanceTimersByTimeAsync(Math.min(step, ms - t)); await settle(4); }
  await settle();
}

/** What iOS tells the app: AppState.currentState and a 'change' to every listener (the store's, from init). */
function setAppState(s: 'active' | 'background') {
  const RN = require('react-native');
  RN.AppState.currentState = s;
  for (const [ev, fn] of (RN.AppState.addEventListener as jest.Mock).mock.calls) if (ev === 'change') fn(s);
}

async function seedFleet(h: StoreHarness) {
  await h.DB.createVehicle({ id: VEH, name: 'Silverback Corolla' });
  await h.DB.upsertDevice({
    device_id: CAR, vehicle_id: VEH, firmware: '0.46.0', hardware: 'V2', transport: 'ble',
    peripheral_id: PID, last_seen_at: 1_000,
  });
  // E45: a CAR by the fleet's own rows has an engine start stored (every phone pulls crank_events). A board with
  // none is a bench board (the chamber board 1c8f5733ce6a): no geofence, no route session (routeEligibility).
  await h.DB.insertCranks(CAR, null, [{
    seq: 1, uptimeMs: 1, epochS: 1_794_700_000, vRest: 12.4, vMin: 9.6, iPeak: -600, durationMs: 900, rInt: 0.006,
    ccaEst: 560, tempC: 25, sampleCount: 4000, bucketMs: 0.256, vMax: 12.6, iMax: 1, iAtVmin: -600, tVminMs: 0,
    tIpeakMs: 0, tRecoverMs: 500, tCatchMs: null, prePoints: 900, flags: 0,
  }]);
  board.crankCount = 1;                                        // the board's own count agrees: no crank pull is due
}

function fixAt(p: { lat: number; lng: number }, speed: number) {
  return { timestamp: Date.now(), coords: { latitude: p.lat, longitude: p.lng, accuracy: 8, speed, altitude: 30 } };
}

async function tripCodes(h: StoreHarness): Promise<string[]> {
  return (await h.DB.listAppEvents()).filter((e) => e.category === 'trip').map((e) => e.code).reverse();
}

const transportOf = (h: StoreHarness) => h.useApp.getState().transport as unknown as { id: string; linkOrigin?: string } | null;

let h: StoreHarness | null = null;
let ios: FakeIos;
let board: FakeBoard;
let loc: FakeLocation;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(new Date('2026-11-16T07:30:00Z'));
  ios = createFakeIos();
  board = ios.addBoard({ peripheralId: PID, deviceId: CAR, inRange: false });
  board.setFlags(TFlag.AT_REST);
  loc = createFakeLocation();
});

afterEach(async () => {
  try { await h?.dispose(); } catch { /* already gone */ }
  h = null;
  try { require('react-native').AppState.currentState = 'active'; } catch { /* torn down */ }
  jest.clearAllTimers();
  jest.useRealTimers();
});

/** End this process as iOS does for memory (not a force-quit): its timers die with it. */
function killProcess(): Record<string, string> {
  const storage = { ...(h!.fakes.asyncStorage!.__INTERNAL_MOCK_STORAGE__ ?? {}) };
  // ⚠️ clearAllTimers also resets the fake clock to where useFakeTimers started it; the phone's clock does not
  // go back when an app dies, so it is put back.
  const now = Date.now();
  jest.clearAllTimers();
  jest.setSystemTime(now);
  ios.terminate();
  h = null;
  return storage;
}

describe('(a) the app is not running when the driver reaches the car', () => {
  it('terminated by iOS: the car comes in range, iOS relaunches the app, the link is adopted, the engine starts GPS, and the park re-arms the geofence', async () => {
    const A = HOME;                       // where the geofence was last armed (a stale spot, as on the Corolla)
    const B = offset(HOME, 3000);         // where the car is actually parked
    const OFFICE = offset(HOME, 9000, 4000);
    loc.move({ ...OFFICE });

    // Morning, at the office: the app runs once, far from the car. Its launch connect waits on the request and gives up.
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(A) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    expect(h.useApp.getState().transport).toBeNull();
    setAppState('background');
    await advance(1_000);

    // iOS ends the suspended app to free memory. Not a force-quit.
    const storage = killProcess();

    // Evening: the driver walks to the car at B. The geofence at A sees nothing (the phone was outside it all day).
    loc.move({ ...B });
    await loc.flush();
    board.setInRange(true);

    // ⚠️ BEFORE E43 NOTHING WAS PRESERVED, SO NOTHING COMPLETES AND NOTHING RELAUNCHES THE APP.
    expect(ios.relaunchDue).toBe(true);

    // iOS relaunches the app in the background. No view mounts, so init() never runs.
    ios.relaunched();
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    const tracker = h.fakes.realTripTracker!;
    await advance(3_000);

    // The link iOS kept is adopted, proven by a reading - not dropped and remade.
    const t = transportOf(h);
    expect(t?.id).toBe(PID);
    expect(['restored', 'watch']).toContain(t?.linkOrigin);
    expect(h.useApp.getState().connection.phase).toBe('ready');
    expect(ios.counters.cancels.get(PID) ?? 0).toBe(0);

    // The engine starts: GPS in the background, exactly as on screen.
    board.setFlags(TFlag.ENGINE_RUNNING | TFlag.CHARGING);
    await advance(1_000);
    expect(loc.location.startLocationUpdatesAsync).toHaveBeenCalledWith(LOCATION_TASK, expect.anything());
    expect(tracker.tracking()).toBe(true);

    // A 2 km drive, fixes delivered to the background task.
    const task = loc.task(LOCATION_TASK)!;
    let p = B;
    for (let i = 1; i <= 10; i++) {
      p = offset(B, i * 200);
      loc.move({ ...p, speedMps: 15 });
      await task({ data: { locations: [fixAt(p, 15)] }, error: null });
      await advance(13_000, 1_000);
    }

    // Parked at P: engine off. The drive ends and P becomes the car's geofence.
    loc.move({ ...p, speedMps: 0 });
    board.setFlags(TFlag.AT_REST);
    await advance(2_000);
    await loc.flush();
    expect(tracker.tracking()).toBe(false);
    const region = loc.regions.find((r) => r.identifier === `park:${CAR}`);
    expect(region).toBeDefined();
    expect(Math.abs(region!.latitude - p.lat)).toBeLessThan(0.0005);   // ~50 m: the park, not A or B

    const codes = await tripCodes(h);
    expect(codes).toEqual(expect.arrayContaining(['trip.started_engine', 'trip.ended', 'trip.geofence_armed']));
    expect(codes.some((c) => c === 'trip.link_restored' || c === 'trip.link_background')).toBe(true);
    expect((await h.DB.listLocations?.(CAR, 0, Number.MAX_SAFE_INTEGER).catch(() => null)) ?? []).not.toBeNull();
  });

  it('a force-quit is honoured: nothing is preserved, nothing relaunches the app', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    const now = Date.now();
    jest.clearAllTimers();
    jest.setSystemTime(now);
    ios.terminate({ forceQuit: true });
    h = null;
    board.setInRange(true);
    expect(ios.relaunchDue).toBe(false);
    expect(board.connected).toBeNull();
  });
});

describe('(a2) the app is suspended, not terminated', () => {
  it('the standing request completes in the background; the link is adopted; the engine starts GPS', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    setAppState('background');
    await advance(60_000, 5_000);
    expect(h.useApp.getState().transport).toBeNull();
    expect(ios.pending.has(PID)).toBe(true);

    board.setInRange(true);
    await advance(3_000);
    expect(transportOf(h)?.linkOrigin).toBe('watch');
    board.setFlags(TFlag.ENGINE_RUNNING | TFlag.CHARGING);
    await advance(1_000);
    expect(h.fakes.realTripTracker!.tracking()).toBe(true);
    expect(loc.location.startLocationUpdatesAsync).toHaveBeenCalled();
    expect(await tripCodes(h)).toEqual(expect.arrayContaining(['trip.link_background', 'trip.started_engine']));
  });
});

describe('(b) nothing else cancels the standing request', () => {
  it('the launch auto-connect, the foreground, the reconnect loop and the geofence hook all wait on it; one native connect, no cancel', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(3_000);
    expect(h.useApp.getState().connection.phase).toBe('ready');

    // The phone walks out of range: the link drops, the reconnect loop starts, the request goes back up.
    const before = ios.counters.nativeConnects.get(PID) ?? 0;
    const cancelsBefore = ios.counters.cancels.get(PID) ?? 0;
    board.setInRange(false);
    await advance(1_000);
    expect(h.useApp.getState().transport).toBeNull();
    expect(h.useApp.getState().reconnecting).toBe(true);
    expect(ios.pending.has(PID)).toBe(true);

    // Five minutes of everything that used to issue its own connect: the backoff loop's attempts, two
    // foregrounds, and a geofence departure (the tracker's reconnect hook).
    setAppState('background');
    await advance(60_000, 1_000);
    setAppState('active');
    await advance(60_000, 1_000);
    loc.move({ ...offset(HOME, 600), speedMps: 15 });
    await loc.flush();
    await advance(60_000, 1_000);
    setAppState('background');
    setAppState('active');
    await advance(120_000, 1_000);

    // One request since the drop, never cancelled, never replaced (a replacement would cancel both - fakeBlePlx).
    expect((ios.counters.nativeConnects.get(PID) ?? 0) - before).toBe(1);
    expect((ios.counters.cancels.get(PID) ?? 0) - cancelsBefore).toBe(0);
    expect(ios.pending.has(PID)).toBe(true);

    // And when the board is back, it completes.
    board.setInRange(true);
    await advance(3_000);
    expect(h.useApp.getState().connection.phase).toBe('ready');
    expect(transportOf(h)?.id).toBe(PID);
  });
});

describe('(c) the 2026-10-29 ghost link', () => {
  it('an OS link no attempt owns is released before the connect, and the connect then holds', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc });          // no driven car: no standing request at all
    await seedFleet(h);
    // An earlier attempt's connect completed after the attempt gave up: CoreBluetooth holds a link nobody owns.
    const { BleManager } = require('react-native-ble-plx');
    const mgr = new BleManager();
    await mgr.connectToDevice(PID);
    expect(ios.links.has(PID)).toBe(true);
    ios.log.length = 0;

    await h.useApp.getState().connectTo({ id: PID, deviceId: CAR, name: 'BBUD-CE4A', rssi: null, kind: 'ble' }, VEH);
    await advance(1_000);
    expect(ios.log.slice(0, 3)).toEqual([`cancel ${PID}`, `unlinked ${PID}`, `connect ${PID} timeout=12000`]);
    expect(h.useApp.getState().connection.phase).toBe('ready');
  });

  it('an offered link that gives no reading (a board mid-reset) is released the same way, and the connect starts afresh', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    setAppState('background');
    // The board comes in range and the request completes - and then the board stops answering (a reset) while
    // iOS still believes in the link.
    board.dead = true;
    board.setInRange(true);
    await advance(30_000, 1_000);
    const codes = await tripCodes(h);
    expect(codes).toContain('trip.link_stale');
    expect(h.useApp.getState().connection.phase).toBe('ready');
    expect(transportOf(h)?.linkOrigin).toBe('fresh');
  });
});

describe('(d) the battery bound: a night parked beside the phone', () => {
  it('one parked link, let go within the designed bound; no wake-up after it until the phone moves', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(5_000);
    expect(h.useApp.getState().connection.phase).toBe('ready');

    // 22:00: the phone goes on the nightstand, app in the background, car parked in range all night.
    setAppState('background');
    const linkUps0 = ios.counters.linkUps.get(PID) ?? 0;
    const bound = REST_CAP_MS / 500 + 120;      // notifications at 2 Hz until the cap, and a margin for the last minute
    for (let hour = 0; hour < 8; hour++) {
      for (let m = 0; m < 6; m++) {
        await advance(10 * 60_000, 5_000);
        expect(ios.counters.notificationsInBackground).toBeLessThanOrEqual(bound);
      }
    }
    // Let go, once; never reconnected while parked; the board is free for another phone; no request open.
    expect(h.useApp.getState().transport).toBeNull();
    expect((ios.counters.linkUps.get(PID) ?? 0) - linkUps0).toBe(0);
    expect(board.connected).toBeNull();
    expect(ios.pending.has(PID)).toBe(false);
    expect(ios.counters.backgroundWakes).toBeLessThanOrEqual(bound + 10);
    expect(await tripCodes(h)).toContain('trip.link_rested');
    // Its 'down' row says why, and Problems & events files it with the routine drops.
    const down = (await h.DB.listLinkEvents(CAR, 0)).filter((r) => r.event === 'down');
    expect(down).toHaveLength(1);
    expect(down[0].reason).toMatch(/released by the app/);

    // Morning: opening the app is the user at the car - it connects again.
    setAppState('active');
    await advance(5_000);
    expect(h.useApp.getState().connection.phase).toBe('ready');
  });

  it('the geofence departure after a rested night re-opens the request (the next drive is caught)', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(5_000);
    setAppState('background');
    await advance(20 * 60_000, 5_000);
    await loc.flush();
    expect(h.useApp.getState().transport).toBeNull();
    expect(ios.pending.has(PID)).toBe(false);
    // Morning: the car leaves with the phone in it. The board leaves... with the phone: still in range of it.
    loc.move({ ...offset(HOME, 600), speedMps: 15 });
    await loc.flush();
    await advance(3_000);
    expect(h.useApp.getState().connection.phase).toBe('ready');
    board.setFlags(TFlag.ENGINE_RUNNING | TFlag.CHARGING);
    await advance(1_000);
    expect(h.fakes.realTripTracker!.tracking()).toBe(true);
  });
});

describe('(e) two phones, one central slot', () => {
  it('while the other phone holds the board the app waits without churning; when it lets go the app takes it, then lets go itself', async () => {
    board.setInRange(true);
    board.setOtherCentral(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    expect(h.useApp.getState().transport).toBeNull();
    expect(h.useApp.getState().lastError).toMatch(/timed out/i);

    // Ten minutes of the user opening and leaving the app, the other phone still on the board.
    for (let i = 0; i < 5; i++) {
      setAppState('active');
      await advance(60_000, 2_000);
      setAppState('background');
      await advance(60_000, 2_000);
    }
    expect(ios.counters.nativeConnects.get(PID)).toBe(1);   // one standing request the whole time
    expect(ios.pending.has(PID)).toBe(true);
    const failures = (await h.DB.listAppEvents()).filter((e) => e.code === 'connect.failed');
    expect(failures.length).toBeLessThanOrEqual(6);           // the 60 s limiter: a handful, not one per attempt

    // The other phone lets go; the board re-advertises; the request takes it.
    board.setOtherCentral(false);
    await advance(3_000);
    expect(board.connected).toBe('us');
    expect(h.useApp.getState().connection.phase).toBe('ready');

    // Parked, app in the background: let go within the bound, and not taken back - so the other phone can have it.
    await advance(REST_CAP_MS + 60_000, 5_000);
    expect(board.connected).toBeNull();
    board.setOtherCentral(true);
    await advance(30 * 60_000, 10_000);
    expect(board.connected).toBe('other');
    expect(ios.pending.has(PID)).toBe(false);
  });
});

/* ---- E43, Chris's additions: one link, the user's choice, the household ---- */

const BENCH = 'BE7C0000-0000-4000-8000-00000000BE7C';
const CAR_B = '441d644f733a';
const PID_B = 'B0B0B0B0-441D-444F-8733-00000000733A';

describe('(g) Developer Mode on a bench board while the car\'s request is open', () => {
  it('the request yields, a waiting automatic attempt gives way at once, nothing steals the link back; leaving Developer Mode keeps the board; after a disconnect the car is waited for in the background, not on screen', async () => {
    const bench = ios.addBoard({ peripheralId: BENCH, deviceId: 'a1b2c3d4be7c', inRange: true });
    bench.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(2_000);
    // The launch's automatic attempt is now waiting on the car's request (the car is away).
    expect(ios.pending.has(PID)).toBe(true);
    expect(h.useApp.getState().connection.phase).toBe('connecting');

    // Developer Mode: /connect, the bench board's row. It connects within a second, not after the 12 s wait.
    const devConnect = h.useApp.getState().connectTo({ id: BENCH, deviceId: 'BE7C', name: 'BBUD-BE7C', rssi: null, kind: 'ble' }, null);
    await advance(1_500);
    await devConnect;
    expect(transportOf(h)?.id).toBe(BENCH);
    expect(h.useApp.getState().connection.phase).toBe('ready');
    // The car's request yielded: suspended while the user's link is live.
    expect(ios.pending.has(PID)).toBe(false);

    // The car comes in range during the session: nothing connects to it, nothing steals the link.
    board.setInRange(true);
    setAppState('active');
    await h.useApp.getState().reconnectIfIdle();
    await advance(60_000, 2_000);
    expect(transportOf(h)?.id).toBe(BENCH);
    expect(board.connected).toBeNull();

    // Leaving Developer Mode does NOT let the bench board go: Live Diagnostics on it is one Back away.
    const { setDeveloperOpen } = require('../src/state/linkKeeper');
    setDeveloperOpen(true);
    setDeveloperOpen(false);
    await advance(10_000, 1_000);
    expect(transportOf(h)?.id).toBe(BENCH);
    // The user disconnects from it. On screen nothing connects by itself - the app does not jump to the car.
    await h.useApp.getState().disconnectByUser();
    await advance(30_000, 1_000);
    expect(transportOf(h)).toBeNull();
    expect(board.connected).toBeNull();
    // The phone is locked: the car is waited for again and connects; the bench board stays let go.
    setAppState('background');
    await advance(3_000);
    expect(transportOf(h)?.id).toBe(PID);
    expect(transportOf(h)?.linkOrigin).toBe('watch');
    expect(bench.connected).toBeNull();
    expect(ios.counters.nativeConnects.get(BENCH)).toBe(1);   // the bench board, let go, is not reconnected
  });

  it('with Developer Mode open the bench board is kept with the phone locked (a console capture); closed, it is let go a minute into the background', async () => {
    const bench = ios.addBoard({ peripheralId: BENCH, deviceId: 'a1b2c3d4be7c', inRange: true });
    bench.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(2_000);
    const { setDeveloperOpen } = require('../src/state/linkKeeper');
    setDeveloperOpen(true);
    await h.useApp.getState().connectTo({ id: BENCH, deviceId: 'BE7C', name: 'BBUD-BE7C', rssi: null, kind: 'ble' }, null);
    await advance(1_000);
    setAppState('background');
    await advance(10 * 60_000, 5_000);
    expect(transportOf(h)?.id).toBe(BENCH);
    setDeveloperOpen(false);
    await advance(5_000);
    expect(bench.connected).toBeNull();
    expect(ios.pending.has(PID)).toBe(true);
    expect(await tripCodes(h)).toContain('trip.link_yielded');
  });

  it('a bench board left connected when the app goes to the background is let go after a minute, and the car is waited for', async () => {
    const bench = ios.addBoard({ peripheralId: BENCH, deviceId: 'a1b2c3d4be7c', inRange: true });
    bench.setFlags(TFlag.ENGINE_RUNNING | TFlag.CHARGING);     // a bench supply at 14 V reads as charging
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(2_000);
    await h.useApp.getState().connectTo({ id: BENCH, deviceId: 'BE7C', name: 'BBUD-BE7C', rssi: null, kind: 'ble' }, null);
    await advance(1_000);
    setAppState('background');
    await advance(30_000);
    expect(transportOf(h)?.id).toBe(BENCH);                    // a glance at another app keeps it
    await advance(40_000);
    expect(bench.connected).toBeNull();
    expect(ios.pending.has(PID)).toBe(true);
  });
});

describe('(h) a user session on another board during a recording drive', () => {
  it('the route keeps recording on GPS while the bench board has the link; disconnecting the bench does not end it; the car\'s board is re-adopted', async () => {
    board.setInRange(true);
    const bench = ios.addBoard({ peripheralId: BENCH, deviceId: 'a1b2c3d4be7c', inRange: true });
    bench.setFlags(TFlag.ENGINE_RUNNING | TFlag.CHARGING);     // must not end the car's drive as "another board's engine"
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(3_000);
    const tracker = h.fakes.realTripTracker!;
    board.setFlags(TFlag.ENGINE_RUNNING | TFlag.CHARGING);
    await advance(1_000);
    expect(tracker.tracking()).toBe(true);
    const task = loc.task(LOCATION_TASK)!;
    const drive = async (from: number, n: number) => {
      for (let i = from; i < from + n; i++) {
        const p = offset(HOME, i * 200);
        loc.move({ ...p, speedMps: 15 });
        await task({ data: { locations: [fixAt(p, 15)] }, error: null });
        await advance(13_000, 1_000);
      }
    };
    await drive(1, 3);
    const fixesBefore = (await h.DB.listLocations(CAR, 0, Number.MAX_SAFE_INTEGER)).length;

    // The passenger opens Developer Mode on the bench board in their lap.
    await h.useApp.getState().connectTo({ id: BENCH, deviceId: 'BE7C', name: 'BBUD-BE7C', rssi: null, kind: 'ble' }, null);
    await advance(1_000);
    expect(transportOf(h)?.id).toBe(BENCH);
    const { recordingElsewhere } = require('../src/state/linkKeeper');
    expect(recordingElsewhere(h.useApp.getState().activeDeviceId)).toBe(CAR);   // the screens' one-line note
    await drive(4, 3);
    expect(tracker.tracking()).toBe(true);
    expect((await h.DB.listLocations(CAR, 0, Number.MAX_SAFE_INTEGER)).length).toBeGreaterThan(fixesBefore);

    // Done with the bench board: the user disconnects it. The car's drive is NOT ended (it is not that board's).
    // While the app is on screen nothing connects by itself; once the phone is put away the car's board is
    // re-adopted.
    await h.useApp.getState().disconnectByUser();
    await advance(3_000);
    expect(transportOf(h)).toBeNull();
    expect(tracker.tracking()).toBe(true);
    setAppState('background');
    await advance(3_000);
    expect(transportOf(h)?.id).toBe(PID);
    await drive(7, 2);
    expect(tracker.tracking()).toBe(true);
    expect(tracker.sessionDeviceId()).toBe(CAR);
    const ended = (await h.DB.listAppEvents()).filter((e) => e.code === 'trip.ended');
    expect(ended).toHaveLength(0);
  });
});

describe('(i) the household handover: two phones, one parked car', () => {
  it('the other phone holds the car; it drives off with this phone inside; the geofence starts the route, nothing gives up, the board is taken when the other phone falls behind', async () => {
    board.setInRange(true);
    board.setOtherCentral(true);                               // the other household phone, beside the car all evening
    loc.move({ ...HOME });
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.fakes.realTripTracker!.armGeofences();
    await loc.flush();                                         // this phone is inside the car's geofence
    await h.useApp.getState().init();
    await advance(13_000);
    setAppState('background');
    // Forty minutes: longer than the reconnect loop's 30 min give-up. The request does not give up.
    await advance(40 * 60_000, 10_000);
    expect(ios.pending.has(PID)).toBe(true);
    expect(ios.counters.nativeConnects.get(PID)).toBe(1);

    // The car leaves with THIS phone inside. The geofence Exit starts the route at once, on probation.
    loc.move({ ...offset(HOME, 400), speedMps: 15 });
    await loc.flush();
    await advance(1_000);
    const tracker = h.fakes.realTripTracker!;
    expect(tracker.tracking()).toBe(true);
    expect(await tripCodes(h)).toContain('trip.started_geofence');

    // The other phone, left at home, falls out of range: the board re-advertises and this phone's request completes.
    board.setOtherCentral(false);
    await advance(3_000);
    expect(transportOf(h)?.id).toBe(PID);
    board.setFlags(TFlag.ENGINE_RUNNING | TFlag.CHARGING);
    await advance(1_000);
    expect(tracker.tracking()).toBe(true);
    expect(tracker.sessionDeviceId()).toBe(CAR);
  });
});

describe('(j) several cars in the household', () => {
  async function twoCars() {
    const b = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: false });
    b.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc });
    await seedFleet(h);
    await h.DB.createVehicle({ id: 'veh-b', name: 'Lukesmobile' });
    await h.DB.upsertDevice({ device_id: CAR_B, vehicle_id: 'veh-b', firmware: '0.46.0', hardware: 'V2', transport: 'ble',
      peripheral_id: PID_B, last_seen_at: 2_000 });
    return b;
  }

  it('a standing request to every car this phone knows - including one it never drove; the one in range is linked; the others wait, suspended while linked and back up after', async () => {
    const carB = await twoCars();
    await h!.useApp.getState().init();
    await advance(13_000);
    setAppState('background');
    await advance(1_000);
    expect(ios.pending.has(PID)).toBe(true);
    expect(ios.pending.has(PID_B)).toBe(true);

    carB.setInRange(true);
    await advance(3_000);
    expect(transportOf(h!)?.id).toBe(PID_B);
    expect(ios.pending.has(PID)).toBe(false);                // one transport, one central slot per board: suspended

    await advance(16 * 60_000, 5_000);                         // parked: the bound lets B go
    expect(carB.connected).toBeNull();
    expect(ios.pending.has(PID_B)).toBe(false);                // B rests until the phone moves
    expect(ios.pending.has(PID)).toBe(true);                   // the other car is waited for again
  });
});

describe('(k) a household car this phone has never connected to', () => {
  it('no discovery scan in the background: a preserved scan could relaunch the app for every advertising household board', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc });
    await h.DB.createVehicle({ id: VEH, name: 'Silverback Corolla' });
    await h.DB.upsertDevice({ device_id: CAR, vehicle_id: VEH, firmware: '0.46.0', hardware: 'V2', transport: 'ble', last_seen_at: 1_000 });
    require('../src/device/bleTransport').bleManager();   // Bluetooth asked (E41: a vehicle with a monitor)
    await h.useApp.getState().init();
    await advance(2_000);
    expect(ios.scanning).toBe(true);
    setAppState('background');
    await advance(2_000);
    expect(ios.scanning).toBe(false);
  });

  it('is learned from its advertisement (no CoreBluetooth id here yet), and a board that is not ours is never connected', async () => {
    // The device row came from the cloud: another household phone paired it, so there is no peripheral id here.
    const stranger = ios.addBoard({ peripheralId: 'DEAD0000-0000-4000-8000-00000000DEAD', deviceId: 'ffffffffdead', inRange: true });
    h = loadStore({ ble: ios, realTripTracker: loc });
    await h.DB.createVehicle({ id: VEH, name: 'Silverback Corolla' });
    await h.DB.upsertDevice({ device_id: CAR, vehicle_id: VEH, firmware: '0.46.0', hardware: 'V2', transport: 'ble', last_seen_at: 1_000 });
    require('../src/device/bleTransport').bleManager();   // Bluetooth asked (E41: a vehicle with a monitor)
    await h.useApp.getState().init();
    await advance(2_000);
    expect(ios.scanning).toBe(true);                           // in the foreground only (see linkKeeper)
    expect(ios.counters.nativeConnects.get(stranger.peripheralId) ?? 0).toBe(0);

    board.setInRange(true);                                    // the car, advertising BBUD-CE4A
    await advance(3_000);
    expect(transportOf(h)?.id).toBe(PID);
    expect((await h.DB.listDevices()).find((d) => d.device_id === CAR)?.peripheral_id).toBe(PID);
    expect(ios.counters.nativeConnects.get(stranger.peripheralId) ?? 0).toBe(0);
  });

  it('an advertised name that matches but turns out to be another board is refused before anything is written', async () => {
    const impostor = ios.addBoard({ peripheralId: 'FACE0000-0000-4000-8000-00000000FACE', deviceId: '9999999ace4a', inRange: true });
    impostor.advertisedName = 'BBUD-CE4A';                     // the same last two MAC bytes as the car
    h = loadStore({ ble: ios, realTripTracker: loc });
    await h.DB.createVehicle({ id: VEH, name: 'Silverback Corolla' });
    await h.DB.upsertDevice({ device_id: CAR, vehicle_id: VEH, firmware: '0.46.0', hardware: 'V2', transport: 'ble', last_seen_at: 1_000 });
    require('../src/device/bleTransport').bleManager();   // Bluetooth asked (E41: a vehicle with a monitor)
    await h.useApp.getState().init();
    await advance(5_000);
    expect(ios.counters.nativeConnects.get(impostor.peripheralId)).toBe(1);
    expect(h.useApp.getState().transport).toBeNull();
    expect((await h.DB.listDevices()).map((d) => d.device_id)).toEqual([CAR]);
    expect((await h.DB.listDevices())[0].peripheral_id).toBeNull();
    // The impostor's id is someone else's: it is written nowhere - not the (synced) event log, not the error shown.
    const logged = (await h.DB.listAppEvents()).map((e) => `${e.message} ${e.detail ?? ''}`).join(' ');
    expect(logged).not.toContain('9999999ace4a');
    expect(h.useApp.getState().lastError ?? '').toMatch(/not the one it was taken for/);
    expect(h.useApp.getState().lastError ?? '').not.toContain('9999999ace4a');
  });
});

describe('(l) E42\'s geofence, per car, for every car this phone links to', () => {
  it('a household car this phone never drove, linked parked: its geofence is armed (it has started an engine before)', async () => {
    board.setInRange(true);
    board.crankCount = 14;                                     // the board's own lifetime start count
    h = loadStore({ ble: ios, realTripTracker: loc });         // no parked spot for it on this phone
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(5_000);
    await loc.flush();
    expect(h.useApp.getState().connection.phase).toBe('ready');
    expect(loc.regions.map((r) => r.identifier)).toContain(`park:${CAR}`);
  });

  it('a bench board on a desk never gets one (no engine start, not one of the cars)', async () => {
    const bench = ios.addBoard({ peripheralId: BENCH, deviceId: 'a1b2c3d4be7c', inRange: true });
    bench.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc });
    await h.useApp.getState().connectTo({ id: BENCH, deviceId: 'BE7C', name: 'BBUD-BE7C', rssi: null, kind: 'ble' }, null);
    await advance(5_000);
    await loc.flush();
    expect(loc.regions).toEqual([]);
  });
});

describe('sign-out and Android', () => {
  it('sign-out forgets the cars: the next launch waits for nothing', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    expect(ios.pending.has(PID)).toBe(true);
    await h.useApp.getState().disconnectByUser();
    await require('../src/state/linkKeeper').forgetLinkTarget();
    await advance(1_000);
    expect(ios.pending.has(PID)).toBe(false);
    const storage = killProcess();
    expect(JSON.parse(storage['ble.standing']).targets).toEqual([]);
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    await advance(5_000);
    expect(ios.counters.nativeConnects.get(PID)).toBe(1);   // only process 1's
  });

  it('Android is unchanged: no restore identifier, no standing request, a timed connect per attempt', async () => {
    const RN = require('react-native');
    const was = RN.Platform.OS;
    try {
      h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
      require('react-native').Platform.OS = 'android';
      await seedFleet(h);
      await h.useApp.getState().init();
      await advance(13_000);
      expect(ios.restoreId).toBeNull();
      expect(ios.connectCalls.every(([, timeout]) => timeout === 12_000)).toBe(true);
      expect(ios.pending.has(PID)).toBe(false);
    } finally { require('react-native').Platform.OS = was; }
  });
});

describe('the user\'s connect outranks the app\'s', () => {
  it('nothing automatic replaces a live link: a queued automatic attempt stands aside', async () => {
    board.setInRange(true);
    const bench = ios.addBoard({ peripheralId: BENCH, deviceId: 'a1b2c3d4be7c', inRange: true });
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().connectTo({ id: BENCH, deviceId: 'BE7C', name: 'BBUD-BE7C', rssi: null, kind: 'ble' }, null);
    await advance(1_000);
    // An automatic connect to the car arrives (a geofence hook, a completed request): it must not take the link.
    await expect(h.useApp.getState().connectTo({ id: PID, deviceId: CAR, name: 'Corolla', rssi: null, kind: 'ble' }, VEH, { origin: 'auto' }))
      .rejects.toThrow(/user chose|already connected/i);
    expect(transportOf(h)?.id).toBe(BENCH);
    void bench;
  });
});

/* ---- the ship-gate review's findings, kept as regressions ---------------- */

async function seedB(hh: StoreHarness) {
  await hh.DB.createVehicle({ id: 'veh-b', name: 'Lukesmobile' });
  await hh.DB.upsertDevice({ device_id: CAR_B, vehicle_id: 'veh-b', firmware: '0.46.0', hardware: 'V2', transport: 'ble',
    peripheral_id: PID_B, last_seen_at: 2_000 });
}

describe('(m) review R1: no orphaned adapter request after a relaunch that restored PENDING peripherals', () => {
  /*
   * MultiplatformBleAdapter puts every restored peripheral, pending included,
   * in connectedPeripherals (BleModule.swift:178-179), so a cancel of one takes
   * the CONNECTED branch (:466-482): native cancel, JS request NOT disposed. The
   * next connect for it is cancelled natively when that orphan is replaced, and
   * bleWatch believed it open while iOS had none: the car was never reached.
   */
  it('two cars, both requests restored pending; car B links and leaves; car A is still reached', async () => {
    const carB = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: false });
    carB.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc });
    await seedFleet(h); await seedB(h);
    await h.useApp.getState().init();
    await advance(13_000);
    setAppState('background');
    await advance(1_000);
    expect(ios.pending.has(PID)).toBe(true);
    expect(ios.pending.has(PID_B)).toBe(true);
    const storage = killProcess();

    // The user opens the app later, away from both cars: iOS restores both pending requests.
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'active' });
    await seedFleet(h); await seedB(h);       // the phone's SQLite persists across processes; the harness's does not
    await h.useApp.getState().init();
    await advance(15_000);

    carB.setInRange(true);
    await advance(5_000);
    expect(transportOf(h)?.id).toBe(PID_B);   // A's request was suspended while B is linked
    carB.setInRange(false);                   // B leaves: every car is waited for again
    await advance(30_000, 1_000);
    expect(ios.pending.has(PID)).toBe(true);  // a request iOS really holds, not one bleWatch only believes in

    board.setInRange(true);
    await advance(5_000, 500);
    expect(transportOf(h)?.id).toBe(PID);
  });

  it('one car and a bench board: after a restoring relaunch, a session on the bench board does not leave the car unreachable', async () => {
    const bench = ios.addBoard({ peripheralId: BENCH, deviceId: 'a1b2c3d4be7c', inRange: true });
    bench.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    setAppState('background');
    await advance(1_000);
    const storage = killProcess();

    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'active' });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(15_000);
    await h.useApp.getState().connectTo({ id: BENCH, deviceId: 'BE7C', name: 'BBUD-BE7C', rssi: null, kind: 'ble' }, null);
    await advance(2_000);
    expect(transportOf(h)?.id).toBe(BENCH);
    await h.useApp.getState().disconnectByUser();       // done with the bench board
    setAppState('background');                           // the phone is put away: the car is waited for again
    await advance(2_000);
    expect(ios.pending.has(PID)).toBe(true);

    board.setInRange(true);
    await advance(5_000, 500);
    expect(transportOf(h)?.id).toBe(PID);
  });

  it('a user\'s tap never joins a request bleWatch merely believes is open: it is re-issued', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    expect(ios.pending.has(PID)).toBe(true);
    // Something outside bleWatch's knowledge kills the request natively (the orphan's shape): bleWatch still
    // believes it open.
    ios.pending.delete(PID);
    board.setInRange(true);
    await advance(2_000);
    expect(transportOf(h)).toBeNull();
    // The user taps Connect on the car: a fresh native request, which completes.
    const tap = h.useApp.getState().connectTo({ id: PID, deviceId: CAR, name: 'Corolla', rssi: null, kind: 'ble' }, VEH);
    tap.catch(() => {});
    await advance(3_000);
    expect(transportOf(h)?.id).toBe(PID);
  });
});

describe('(n) review R2: the car that woke the app is adopted inside iOS\'s background window, whatever the restore order', () => {
  it.each([['connected-first'], ['pending-first']] as const)('restored list %s', async (order) => {
    ios.restoreOrder = order;
    const carB = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: false });
    carB.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h); await seedB(h);
    await h.useApp.getState().init();
    await advance(13_000);
    setAppState('background');
    await advance(1_000);
    const storage = killProcess();
    board.setInRange(true);                   // car A comes in range: its preserved request completes
    expect(ios.relaunchDue).toBe(true);
    ios.relaunched();
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    let t = 0;
    while (transportOf(h)?.id !== PID && t < 30_000) { await advance(500, 500); t += 500; }
    expect(transportOf(h)?.id).toBe(PID);
    expect(t).toBeLessThanOrEqual(5_000);     // iOS gives a woken app ~10 s
    // Only the connected peripheral was offered; B's restored pending request is the standing request's job.
    expect(ios.pending.has(PID_B)).toBe(false); // suspended while A is linked
  });
});

describe('(o) review R3: the 15 min cap holds through key-on blips', () => {
  it('a parked car whose flags leave AT_REST for a moment every 8 minutes (a module wake over 2 A) is still let go by the cap', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(5_000);
    expect(h.useApp.getState().connection.phase).toBe('ready');
    setAppState('background');
    let releasedAtMin: number | null = null;
    for (let m = 0; m < 120; m += 8) {
      await advance(8 * 60_000 - 1_000, 5_000);
      if (board.connected == null && releasedAtMin == null) releasedAtMin = m + 8;
      board.setFlags(0);                      // KeyOn: |I| >= 2 A or a 0.2 V dip (firmware CarState.h:209-210)
      await advance(1_000, 500);
      board.setFlags(TFlag.AT_REST);
    }
    expect(board.connected).toBeNull();
    expect(releasedAtMin).not.toBeNull();
    expect(releasedAtMin!).toBeLessThanOrEqual(16);
  });

  it('an engine run resets the cap clock: a drive is never cut', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(5_000);
    setAppState('background');
    board.setFlags(TFlag.ENGINE_RUNNING | TFlag.CHARGING);
    await advance(30 * 60_000, 5_000);       // half an hour idling in the driveway, app in the background
    expect(board.connected).toBe('us');
  });
});

describe('the battery bound\'s guards', () => {
  it('three parked links inside half an hour: the third is let go at once, and the car rests (B10)', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(5_000);
    setAppState('background');
    for (let i = 0; i < 2; i++) {
      await advance(60_000, 2_000);               // a minute linked, parked
      board.setInRange(false);                    // the edge of range
      await advance(5_000);
      board.setInRange(true);                     // back: the request completes again
      await advance(3_000);
    }
    expect(board.connected).toBeNull();           // the third parked link was let go on its first frames
    expect(ios.pending.has(PID)).toBe(false);     // and the car rests: no request until the phone moves
    const rested = (await h.DB.listAppEvents()).find((e) => e.code === 'trip.link_rested');
    expect(rested?.detail).toMatch(/kept reconnecting/);
  });

  it('the rest is saved: a relaunch beside the parked car does not reconnect and start the 10-15 minutes over', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(5_000);
    setAppState('background');
    await advance(16 * 60_000, 5_000);
    expect(board.connected).toBeNull();
    const storage = killProcess();
    const calls0 = ios.connectCalls.length;
    // iOS relaunches the app in the background for something else (a location delivery for another car).
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    await advance(30_000, 2_000);
    expect(ios.connectCalls.length).toBe(calls0);
    expect(board.connected).toBeNull();
  });

  it('time away is not parked time: back after half an hour, the link is kept while its own dwell runs (B7)', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(5_000);
    setAppState('background');
    await advance(2 * 60_000, 5_000);
    board.setInRange(false);                      // the phone leaves for half an hour
    await advance(30 * 60_000, 30_000);
    board.setInRange(true);
    await advance(60_000, 2_000);
    expect(board.connected).toBe('us');
  });
});

describe('the user\'s choice and other boards\' offered links', () => {
  it('a user\'s connect to one car suspends the requests to the others (P10)', async () => {
    const carB = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: false });
    void carB;
    h = loadStore({ ble: ios, realTripTracker: loc });
    await seedFleet(h); await seedB(h);
    await h.useApp.getState().init();
    await advance(13_000);
    expect(ios.pending.has(PID_B)).toBe(true);
    const tap = h.useApp.getState().connectTo({ id: PID, deviceId: CAR, name: 'Corolla', rssi: null, kind: 'ble' }, VEH);
    tap.catch(() => {});
    await advance(2_000);
    expect(ios.pending.has(PID)).toBe(true);      // the user's board: its request is open
    expect(ios.pending.has(PID_B)).toBe(false);   // the other car's is suspended while the user's choice holds
  });

  it('an offered link to another board while a link the app made itself is live is let go at once (P8)', async () => {
    board.setInRange(true);
    const carB = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: true });
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h); await seedB(h);
    // An automatic link (no user session anywhere, so only the live-link guard can let B go).
    await h.useApp.getState().connectTo({ id: PID, deviceId: CAR, name: 'Corolla', rssi: null, kind: 'ble' }, VEH, { origin: 'auto' });
    await advance(1_000);
    expect(transportOf(h)?.id).toBe(PID);
    // Car B's link exists at the OS and is offered (a restoration, a race).
    const { BleManager } = require('react-native-ble-plx');
    await new BleManager().connectToDevice(PID_B);
    require('../src/device/bleWatch').noteRestored({ connectedPeripherals: [{ id: PID_B }] });
    await advance(2_000);
    expect(transportOf(h)?.id).toBe(PID);
    expect(carB.connected).toBeNull();          // released: it would hold B's only slot against its own driver's phone
  });

  it('two cars restored connected at once: the first is adopted, the second\'s link is let go (S2)', async () => {
    const carB = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: false });
    carB.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc });
    await seedFleet(h); await seedB(h);
    await h.useApp.getState().init();
    await advance(13_000);
    setAppState('background');
    await advance(1_000);
    const storage = killProcess();
    board.setInRange(true);
    carB.setInRange(true);                       // both cars in the driveway: both preserved requests complete
    ios.relaunched();
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    await advance(5_000);
    const linked = transportOf(h)?.id;
    expect([PID, PID_B]).toContain(linked);
    const other = linked === PID ? carB : board;
    expect(other.connected).toBeNull();
  });
});

describe('a second board offered while a connect is in flight', () => {
  it('is let go when the first board\'s link is installed - one link at a time', async () => {
    const carB = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: true });
    h = loadStore({ ble: ios, realTripTracker: loc });
    await seedFleet(h); await seedB(h);
    // As at a relaunch: the shared manager exists (restoration fires as it is created) and B's link is held.
    require('../src/device/bleTransport').bleManager();
    const { BleManager } = require('react-native-ble-plx');
    await new BleManager().connectToDevice(PID_B);
    // A's connect is in flight (A not yet in range) when B is offered: B's handler only waits.
    const pA = h.useApp.getState().connectTo({ id: PID, deviceId: CAR, name: 'Corolla', rssi: null, kind: 'ble' }, VEH, { origin: 'auto' });
    pA.catch(() => {});
    await advance(1_000);
    require('../src/device/bleWatch').noteRestored({ connectedPeripherals: [{ id: PID_B }] });
    await advance(1_000);
    expect(require('../src/device/bleWatch').offeredIds()).toEqual([PID_B]);
    board.setInRange(true);                        // A arrives: its link is installed
    await advance(2_000);
    expect(transportOf(h)?.id).toBe(PID);
    expect(carB.connected).toBeNull();
  });
});

describe('sign-out, with the fleet still on the phone', () => {
  it('the next launch neither waits for the cars nor scans for them (S1)', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    await h.useApp.getState().disconnectByUser();
    await require('../src/state/linkKeeper').forgetLinkTarget();
    await advance(1_000);
    const storage = killProcess();
    const calls0 = ios.connectCalls.length;
    h = loadStore({ ble: ios, realTripTracker: loc, storage });
    await seedFleet(h);                            // the vehicles are still in the phone's database
    await h.useApp.getState().init();             // a launch to the login screen still runs init
    await advance(5_000);
    expect(ios.connectCalls.length).toBe(calls0);
    expect(ios.scanning).toBe(false);
    // Signing in again resumes.
    require('../src/state/linkKeeper').resumeLinkTargets();
    await advance(2_000);
    expect(ios.pending.has(PID)).toBe(true);
  });
});

describe('Bluetooth off and on', () => {
  it('the link drops, nothing is issued while off, and the car is reconnected when it comes back on', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(3_000);
    expect(h.useApp.getState().connection.phase).toBe('ready');
    setAppState('background');
    ios.setState('PoweredOff');
    await advance(2_000);
    expect(h.useApp.getState().transport).toBeNull();
    const calls = ios.connectCalls.length;
    await advance(5 * 60_000, 5_000);             // the reconnect loop runs; nothing reaches the radio
    expect(ios.connectCalls.length).toBe(calls);
    ios.setState('PoweredOn');
    await advance(3_000);
    expect(h.useApp.getState().connection.phase).toBe('ready');
    expect(transportOf(h)?.id).toBe(PID);
  });
});

/* ---- the re-review (19471e1) ------------------------------------------------ */

/** Both sign-out paths, in their order since the re-review: pause the keeper, disconnect, forget the geofences. */
async function signOut(hh: StoreHarness) {
  await require('../src/state/linkKeeper').forgetLinkTarget();
  await hh.useApp.getState().disconnectByUser();
  await hh.fakes.realTripTracker!.forgetRoutes();
}

describe('(p) re-review T1: nothing stays linked behind the login screen', () => {
  it('car A linked, car B in range: after sign-out neither is linked, and nothing links later', async () => {
    board.setInRange(true);
    const carB = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: true });
    carB.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h); await seedB(h);
    await h.useApp.getState().init();
    await advance(5_000);
    expect([PID, PID_B]).toContain(transportOf(h)?.id);
    const p = signOut(h);
    await advance(1_000, 100);
    await p;
    await advance(10_000, 500);
    setAppState('background');
    await advance(10_000, 500);
    expect(transportOf(h)).toBeNull();
    expect(board.connected).toBeNull();
    expect(carB.connected).toBeNull();
  });

  it('an attempt already running when sign-out begins is dropped: waiting on a request, or about to install', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(2_000);
    expect(h.useApp.getState().connection.phase).toBe('connecting');   // the launch attempt, waiting on the car
    await signOut(h);
    board.setInRange(true);
    await advance(15_000, 500);
    expect(transportOf(h)).toBeNull();
    expect(board.connected).toBeNull();
    // Not even briefly: the waiting attempt gave up and its request was closed at once (T1e).
    expect(ios.counters.linkUps.get(PID) ?? 0).toBe(0);
  });

  it('an attempt already past its checks when sign-out begins: its link is disconnected the moment it installs (T1d)', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc });          // no fleet read: a timed request, not a standing one
    await seedFleet(h);
    const pA = h.useApp.getState().connectTo({ id: PID, deviceId: CAR, name: 'Corolla', rssi: null, kind: 'ble' }, VEH, { origin: 'auto' });
    pA.catch(() => {});
    await advance(1_000);
    expect(h.useApp.getState().connection.phase).toBe('connecting');
    await require('../src/state/linkKeeper').forgetLinkTarget();
    board.setInRange(true);                     // its connect completes after the pause
    await advance(3_000);
    expect(transportOf(h)).toBeNull();
    expect(board.connected).toBeNull();
  });

  it('a link offered while signed out is let go, not just left unadopted (T1b)', async () => {
    const carB = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: true });
    h = loadStore({ ble: ios, realTripTracker: loc });
    await seedFleet(h); await seedB(h);
    require('../src/device/bleTransport').bleManager();   // this phone has used Bluetooth before signing out
    await require('../src/state/linkKeeper').forgetLinkTarget();
    const { BleManager } = require('react-native-ble-plx');
    await new BleManager().connectToDevice(PID_B);            // a link the OS holds (restored with the app)
    require('../src/device/bleWatch').noteRestored({ connectedPeripherals: [{ id: PID_B }] });
    await advance(2_000);
    expect(carB.connected).toBeNull();
  });

  it('an automatic connect that installs after the keeper was paused is disconnected at once', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc });
    await seedFleet(h);
    const pA = h.useApp.getState().connectTo({ id: PID, deviceId: CAR, name: 'Corolla', rssi: null, kind: 'ble' }, VEH, { origin: 'auto' });
    pA.catch(() => {});
    await require('../src/state/linkKeeper').forgetLinkTarget();    // sign-out begins while it connects
    await advance(3_000);
    expect(transportOf(h)).toBeNull();
    expect(board.connected).toBeNull();
  });
});

describe('(q) re-review T2: a deliberate Disconnect sticks - and what ends it', () => {
  async function linkedThenDisconnected() {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h!.fakes.realTripTracker!.armGeofences();
    await loc.flush();
    await h!.useApp.getState().init();
    await advance(5_000);
    expect(transportOf(h!)?.id).toBe(PID);
    await h!.useApp.getState().disconnectByUser();
    await advance(1_000);
  }

  it('Disconnect beside the car, then lock the phone: it stays disconnected (no automatic connect, no request)', async () => {
    await linkedThenDisconnected();
    await advance(30_000, 1_000);
    expect(transportOf(h!)).toBeNull();
    setAppState('background');
    await advance(10 * 60_000, 5_000);
    expect(transportOf(h!)).toBeNull();
    expect(ios.pending.has(PID)).toBe(false);
    expect(board.connected).toBeNull();
  });

  it('...across a relaunch too (it is saved)', async () => {
    await linkedThenDisconnected();
    setAppState('background');
    await advance(5_000);
    const storage = killProcess();
    const calls0 = ios.connectCalls.length;
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    await advance(30_000, 2_000);
    expect(ios.connectCalls.length).toBe(calls0);
    expect(board.connected).toBeNull();
  });

  it('ended by the user connecting to it again: afterwards it is waited for as usual', async () => {
    await linkedThenDisconnected();
    await h!.useApp.getState().connectTo({ id: PID, deviceId: CAR, name: 'Corolla', rssi: null, kind: 'ble' }, VEH);
    await advance(2_000);
    expect(transportOf(h!)?.id).toBe(PID);
    setAppState('background');
    board.setInRange(false);                     // the phone walks away: the link drops, the request goes back up
    await advance(5_000);
    expect(ios.pending.has(PID)).toBe(true);
  });

  it('ended by this phone\'s geofence Exit from the car\'s parked spot (a new departure with that car)', async () => {
    await linkedThenDisconnected();
    setAppState('background');
    await advance(10_000, 1_000);
    expect(ios.pending.has(PID)).toBe(false);
    loc.move({ ...offset(HOME, 600), speedMps: 15 });   // the car leaves with the phone in it
    await loc.flush();
    await advance(3_000);
    expect(transportOf(h!)?.id).toBe(PID);
  });

  it('ended after 12 h - at the next moment the app runs (here, a relaunch)', async () => {
    await linkedThenDisconnected();
    setAppState('background');
    await advance(5_000);
    const RELEASE_MAX_MS = require('../src/state/linkKeeper').RELEASE_MAX_MS;
    expect(RELEASE_MAX_MS).toBe(12 * 3600_000);
    let storage = killProcess();
    jest.setSystemTime(Date.now() + 11 * 3600_000);
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    await advance(5_000);
    expect(board.connected).toBeNull();          // 11 h: still let go
    storage = killProcess();
    jest.setSystemTime(Date.now() + 2 * 3600_000);
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    await advance(5_000);
    expect(transportOf(h)?.id).toBe(PID);        // past 12 h: waited for, and reached
  });

  it('ended after 12 h within the same process too - here when the app is next opened (T2d)', async () => {
    await linkedThenDisconnected();
    setAppState('background');
    await advance(5_000);
    jest.setSystemTime(Date.now() + 13 * 3600_000);
    board.setInRange(true);
    setAppState('active');                      // opened 13 h later: the release has run out
    await advance(5_000);
    expect(transportOf(h!)?.id).toBe(PID);
  });

  it('on screen, a Disconnect never jumps to another car; in the background the OTHER cars are waited for, the one let go is not', async () => {
    board.setInRange(true);
    const carB = ios.addBoard({ peripheralId: PID_B, deviceId: CAR_B, inRange: false });
    carB.setFlags(TFlag.AT_REST);
    h = loadStore({ ble: ios, realTripTracker: loc });
    await seedFleet(h); await seedB(h);
    await h.useApp.getState().init();            // the app is open (its AppState listener is registered): A connects
    await advance(3_000);
    expect(transportOf(h)?.id).toBe(PID);
    await h.useApp.getState().disconnectByUser();
    carB.setInRange(true);                       // the other car is right there
    await h.useApp.getState().reconnectIfIdle();
    await advance(60_000, 2_000);
    expect(transportOf(h)).toBeNull();           // no jump on screen
    expect(carB.connected).toBeNull();
    setAppState('background');
    await advance(3_000);
    expect(transportOf(h)?.id).toBe(PID_B);      // the other car, in the background
    expect(board.connected).toBeNull();          // the one let go stays let go
  });
});

describe('(r) re-review T3: a link that completes just after a relaunch is adopted', () => {
  it('the radio starts Unknown; the car, pending at restore, completes right after PoweredOn: adopted, not left held', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    setAppState('background');
    await advance(1_000);
    const storage = killProcess();
    ios.state = 'Unknown';                       // a relaunched central reports Unknown until it powers on
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    await advance(500, 100);
    ios.setState('PoweredOn');
    board.setInRange(true);                      // didConnect for the preserved request, right after PoweredOn
    await advance(10_000, 500);
    expect(transportOf(h)?.id).toBe(PID);
    expect(['restored', 'watch']).toContain(transportOf(h)?.linkOrigin);
  });
});

describe('the cap, the saved rest, and the scan (re-review mutants)', () => {
  it('foreground time is not counted towards the cap: put away after 20 min on screen, the link gets its own dwell (X8)', async () => {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(20 * 60_000, 5_000);           // Live Diagnostics for 20 minutes, the car parked
    setAppState('background');
    await advance(60_000, 2_000);
    expect(board.connected).toBe('us');
  });

  it('a saved rest expires after 24 h (X14)', async () => {
    const at = Date.now();
    const standing = (restedAt: number) => JSON.stringify({
      targets: [{ peripheralId: PID, deviceId: CAR, vehicleId: VEH, name: 'Silverback Corolla' }],
      paused: false, rested: { [CAR]: restedAt }, released: {},
    });
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'ble.standing': standing(at - 23 * 3600_000) }, appState: 'background' });
    await advance(3_000);
    expect(ios.pending.has(PID)).toBe(false);    // 23 h: still resting
    killProcess();
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'ble.standing': standing(at - 25 * 3600_000) }, appState: 'background' });
    await advance(3_000);
    expect(ios.pending.has(PID)).toBe(true);     // 25 h: waited for again
  });

  async function restedCar() {
    board.setInRange(true);
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h!.useApp.getState().init();
    await advance(5_000);
    setAppState('background');
    await advance(16 * 60_000, 5_000);
    const saved = () => JSON.parse(h!.fakes.asyncStorage!.__INTERNAL_MOCK_STORAGE__!['ble.standing']).rested;
    expect(Object.keys(saved())).toEqual([CAR]);
    return saved;
  }

  it('opening the app clears the saved rest, not only the one in memory (X16)', async () => {
    const saved = await restedCar();
    setAppState('active');
    await advance(1_000);
    expect(saved()).toEqual({});
  });

  it('a geofence departure clears the saved rest too (X17)', async () => {
    const saved = await restedCar();
    require('../src/state/linkKeeper').wake(CAR);
    await advance(1_000);
    expect(saved()).toEqual({});
  });

  it('a scan iOS preserved from the last process is stopped at the next launch', async () => {
    // Process 1: the app scans for a household car it has no id for, and iOS ends it before it stopped.
    h = loadStore({ ble: ios, realTripTracker: loc });
    await h.DB.createVehicle({ id: VEH, name: 'Silverback Corolla' });
    await h.DB.upsertDevice({ device_id: CAR, vehicle_id: VEH, firmware: '0.46.0', hardware: 'V2', transport: 'ble', last_seen_at: 1_000 });
    await seedB(h);
    await h.useApp.getState().init();
    await advance(2_000);
    expect(ios.cbScanning).toBe(true);
    const storage = killProcess();
    expect(ios.cbScanning).toBe(true);           // preserved by iOS
    h = loadStore({ ble: ios, realTripTracker: loc, storage, appState: 'background' });
    await advance(3_000);
    expect(ios.cbScanning).toBe(false);
  });
});

describe('(s) final review: never the one to ask for Bluetooth (E41)', () => {
  /*
   * Creating the shared BleManager is what asks iOS for Bluetooth (bleTransport.ts), and E41 asks only once
   * there is a vehicle with a monitor - never on a brand-new install, never behind the login screen. f42b343's
   * sign-out quiesce created it (setDiscovery(null) then a stray-scan stop) and could raise iOS's "turn on
   * Bluetooth" alert too.
   */
  it('a launch signed out (the keeper paused) with no vehicle: no manager, no scan', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'ble.standing': JSON.stringify({ targets: [], paused: true }) } });
    await advance(3_000);
    expect(ios.proc).toBeNull();
    expect(ios.cbScanning).toBe(false);
  });

  it('a brand-new install, nothing stored, no vehicle: no manager, no scan', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc });
    await h.useApp.getState().init();
    await advance(3_000);
    expect(ios.proc).toBeNull();
    expect(ios.cbScanning).toBe(false);
  });

  it('sign-out by a user who never had a monitor: no manager, no scan', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc });
    await advance(1_000);
    expect(ios.proc).toBeNull();
    await require('../src/state/linkKeeper').forgetLinkTarget();
    await advance(2_000);
    expect(ios.proc).toBeNull();
    expect(ios.cbScanning).toBe(false);
  });

  it('a household car from the cloud that this phone never connected to: no manager until Bluetooth is asked', async () => {
    h = loadStore({ ble: ios, realTripTracker: loc });
    await h.DB.createVehicle({ id: VEH, name: 'Silverback Corolla' });
    await h.DB.upsertDevice({ device_id: CAR, vehicle_id: VEH, firmware: '0.46.0', hardware: 'V2', transport: 'ble', last_seen_at: 1_000 });
    await h.useApp.getState().init();
    await advance(3_000);
    expect(ios.proc).toBeNull();                 // the discovery scan waits for E41's ask
  });

  it('once a manager exists, behaviour is as before: a preserved scan is stopped, and sign-out closes the requests', async () => {
    ios.cbScanning = true;                       // a scan iOS preserved from the last process
    h = loadStore({ ble: ios, realTripTracker: loc, storage: { 'trip.parked': parkedAt(HOME) } });
    await seedFleet(h);
    await h.useApp.getState().init();
    await advance(13_000);
    expect(ios.proc).not.toBeNull();             // a car of this phone's: its standing request made the manager
    expect(ios.cbScanning).toBe(false);          // ...and with a manager, the preserved scan is stopped
    expect(ios.pending.has(PID)).toBe(true);
    await signOut(h);
    await advance(2_000);
    expect(ios.pending.has(PID)).toBe(false);
    expect(ios.scanning).toBe(false);
  });
});

void GEOFENCE_TASK;
