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
  jest.clearAllTimers();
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
    jest.clearAllTimers();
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
  it('the request yields, a waiting automatic attempt gives way at once, nothing steals the link back, and leaving re-arms it', async () => {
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

    // Leaving Developer Mode: the bench board is let go, the car's request goes back up and completes.
    const { endUserSession } = require('../src/state/linkKeeper');
    endUserSession({ leavingDeveloper: true });
    await advance(3_000);
    expect(transportOf(h)?.id).toBe(PID);
    expect(transportOf(h)?.linkOrigin).toBe('watch');
    expect(bench.connected).toBeNull();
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
  it('the route keeps recording on GPS while the bench board has the link, and the car\'s board is re-adopted after', async () => {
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
    const { recordingElsewhere, endUserSession } = require('../src/state/linkKeeper');
    expect(recordingElsewhere(h.useApp.getState().activeDeviceId)).toBe(CAR);   // the screens' one-line note
    await drive(4, 3);
    expect(tracker.tracking()).toBe(true);
    expect((await h.DB.listLocations(CAR, 0, Number.MAX_SAFE_INTEGER)).length).toBeGreaterThan(fixesBefore);

    // Developer Mode closed: the bench board goes, the car's board is re-adopted, the drive is linked again.
    endUserSession({ leavingDeveloper: true });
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
  it('is learned from its advertisement (no CoreBluetooth id here yet), and a board that is not ours is never connected', async () => {
    // The device row came from the cloud: another household phone paired it, so there is no peripheral id here.
    const stranger = ios.addBoard({ peripheralId: 'DEAD0000-0000-4000-8000-00000000DEAD', deviceId: 'ffffffffdead', inRange: true });
    h = loadStore({ ble: ios, realTripTracker: loc });
    await h.DB.createVehicle({ id: VEH, name: 'Silverback Corolla' });
    await h.DB.upsertDevice({ device_id: CAR, vehicle_id: VEH, firmware: '0.46.0', hardware: 'V2', transport: 'ble', last_seen_at: 1_000 });
    await h.useApp.getState().init();
    setAppState('background');
    await advance(2_000);
    expect(ios.scanning).toBe(true);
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
    await h.useApp.getState().init();
    setAppState('background');
    await advance(5_000);
    expect(ios.counters.nativeConnects.get(impostor.peripheralId)).toBe(1);
    expect(h.useApp.getState().transport).toBeNull();
    expect((await h.DB.listDevices()).map((d) => d.device_id)).toEqual([CAR]);
    expect((await h.DB.listDevices())[0].peripheral_id).toBeNull();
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

void GEOFENCE_TASK;
