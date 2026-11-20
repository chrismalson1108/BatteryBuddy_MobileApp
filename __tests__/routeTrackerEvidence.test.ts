/**
 * E45 in the tracker: a geofence route is the car's only with that car's engine behind it, and a bench or retired
 * board gets no geofence and no route at all. The real tracker against test-utils/fakeLocation (iOS + Expo as they
 * behave) and a database stub that holds the fleet's own rows for the four boards, from the frozen production
 * fixture: the Silverback Corolla 1c8f5733ce4a, Luke's Camry 1c8f5733cfae, the bench chamber board 1c8f5733ce6a
 * ("Bat test", no engine start ever stored) and the retired 441d644f733a (LukesmobileN16, archived and merged on
 * 11-05). The real eventLog runs, so the diary is asserted as written.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-location', () => require('../test-utils/fakeLocation').sharedFakeLocation().location);
jest.mock('expo-task-manager', () => require('../test-utils/fakeLocation').sharedFakeLocation().taskManager);
jest.mock('../src/db', () => {
  const fx = require('./fixtures/routeAttribution_2026-11-20.json');
  const rows: any[] = [];
  let n = 0;
  return {
    recordLocation: jest.fn(async () => {}),
    recordHeldLocation: jest.fn(async () => {}),
    closeRouteHold: jest.fn(async () => {}),
    rejectRouteHold: jest.fn(async () => true),
    releaseRouteHold: jest.fn(async () => ({ copied: 0, fromS: 0 })),
    listRouteHolds: jest.fn(async () => []),
    listDevices: jest.fn(async () => Object.values(fx.devices)),
    getVehicle: jest.fn(async (id: string) => fx.vehicles[id] ?? null),
    listCranks: jest.fn(async (d: string) => (fx.starts[d] ?? []).map((t: number, i: number) => ({ seq: i + 1, epochS: t }))),
    listAnnotations: jest.fn(async (d: string) => fx.benchAnnotations.filter((a: any) => a.device_id === d)),
    newId: () => `ev${++n}`,
    insertAppEvent: jest.fn(async (r: any) => { rows.push(r); }),
    insertAppEventSync: () => false,
    pruneAppEvents: jest.fn(async () => 0),
    __rows: rows,
  };
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DB from '../src/db';
import { resetEventLogForTests } from '../src/lib/eventLog';
import {
  _resetTripTrackerForTests, armGeofences, endDrive, noteParkedLink, PARKED_LINK_LIVE_MS, REARM_RESTATE_MS, startTracking,
  tracking,
} from '../src/lib/tripTracker';
import { HOME, offset, sharedFakeLocation } from '../test-utils/fakeLocation';

const fake = sharedFakeLocation();
const L = fake.location;
const rows = (DB as any).__rows as any[];
const trip = () => rows.filter((r) => r.category === 'trip');
const codes = () => trip().map((r) => r.code);

const COROLLA = '1c8f5733ce4a';
const CAMRY = '1c8f5733cfae';
const BENCH = '1c8f5733ce6a';
const RETIRED = '441d644f733a';

let clock = 1_795_011_000_000;         // 2026-11-18 14:10Z, before the 14:24Z ghost
let nowSpy: jest.SpyInstance;
const advance = (ms: number) => { clock += ms; };

async function settle() {
  for (let i = 0; i < 10; i++) { await fake.flush(); await new Promise<void>((r) => setImmediate(r)); }
}

beforeEach(async () => {
  fake.reset();
  fake.move({ ...HOME });
  await AsyncStorage.clear();
  _resetTripTrackerForTests();
  resetEventLogForTests();
  rows.length = 0;
  jest.clearAllMocks();
  clock = 1_795_011_000_000;
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => nowSpy.mockRestore());

const deliver = (locations: any[]) => fake.task('batterybuddy-location')!({ data: { locations }, error: null });
let lat = HOME.lat;
/** A fix `metres` north of the last, now, at `speed` m/s. */
function fix(speed: number, metres: number) {
  lat += metres / 111_320;
  return { timestamp: clock, coords: { latitude: lat, longitude: HOME.lng, accuracy: 8, speed, altitude: 0 } };
}

/** Parked spots this phone kept for these boards, iOS monitoring them, the phone inside each. */
async function keptSpots(...ids: string[]) {
  await AsyncStorage.setItem('trip.parked', JSON.stringify(Object.fromEntries(ids.map((id) => [id, { epochS: 1, lat: HOME.lat, lng: HOME.lng, armed: true }]))));
  return armGeofences();
}

describe('a bench board and a retired board get no geofence and no route', () => {
  it('a parked spot kept for them is not monitored; the cars\' are', async () => {
    expect(await keptSpots(COROLLA, BENCH, RETIRED, CAMRY)).toBe(true);
    expect(fake.regions.map((r) => r.identifier).sort()).toEqual([`park:${COROLLA}`, `park:${CAMRY}`]);
  });

  it('the bench board ce6a: the store\'s `car` word (its lifetime crank counter) no longer arms it from a link', async () => {
    expect(await noteParkedLink(BENCH, { car: true })).toBe('not-a-car');
    await settle();
    expect(fake.regions).toEqual([]);
  });

  it('a bench supply at 14 V reads as an engine: no route session for the bench board, and it says why', async () => {
    await startTracking(BENCH);
    await settle();
    expect(tracking()).toBe(false);
    expect(L.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(codes()).toEqual(['trip.start_refused']);
    expect(trip()[0].detail).toContain('eligibility=never-started');
  });

  it('the retired 441d644f733a: an Exit from a spot an old phone kept starts nothing (it did on 11-16 and 11-19)', async () => {
    // As it stood: the region registered by an older build, the phone inside it.
    await AsyncStorage.setItem('trip.parked', JSON.stringify({ [RETIRED]: { epochS: 1, lat: HOME.lat, lng: HOME.lng, armed: true } }));
    await AsyncStorage.setItem(`trip.geofenceState.${RETIRED}`, 'inside');
    await fake.task('batterybuddy-geofence')!({ data: { eventType: 2, region: { identifier: `park:${RETIRED}` } }, error: null });
    await settle();
    expect(tracking()).toBe(false);
    expect(L.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(trip().map((r) => r.detail)).toEqual(['eligibility=retired']);
  });
});

describe('leaving without the car', () => {
  it('Exit while linked to the parked car, the board saying parked: nothing is started for the car', async () => {
    expect(await noteParkedLink(COROLLA, { car: true })).toBe('armed');
    await settle();
    advance(REARM_RESTATE_MS + 1000);
    expect(await noteParkedLink(COROLLA, { car: true })).toBe('rate-limited');   // the next parked frame: still linked
    fake.move({ ...offset(HOME, 400), speedMps: 14 });                            // Chris drives off in the other car
    await settle();
    expect(tracking()).toBe(false);
    expect(codes()).toContain('trip.left_without_car');
    expect(DB.recordLocation).not.toHaveBeenCalled();
    expect(DB.recordHeldLocation).not.toHaveBeenCalled();
  });

  it('a session that hears the board say "not running" while the phone drives: ended, its fixes not the car\'s', async () => {
    await keptSpots(COROLLA);
    await AsyncStorage.setItem(`trip.geofenceState.${COROLLA}`, 'inside');
    await settle();
    advance(PARKED_LINK_LIVE_MS + 1000);
    fake.move({ ...offset(HOME, 400), speedMps: 14 });
    await settle();
    expect(tracking()).toBe(true);
    await deliver([fix(14, 0), fix(15, 150), fix(16, 160)]);
    expect(DB.recordHeldLocation).toHaveBeenCalledTimes(3);
    advance(5000);
    await endDrive(COROLLA);                     // the board, within BLE range of the moving phone, says engine off
    await settle();
    expect(tracking()).toBe(false);
    expect(DB.rejectRouteHold).toHaveBeenCalledTimes(1);
    expect(DB.closeRouteHold).not.toHaveBeenCalled();
    expect(DB.recordLocation).not.toHaveBeenCalled();         // not even a parked spot
    const left = trip().find((r) => r.code === 'trip.left_without_car')!;
    expect(left.message).toBe('Route recording ended (left without the car: the board said its engine was not running while the phone drove): 3 fixes held, not this car\'s');
    expect(left.detail).toContain('verdict=not-car');
  });
});

describe('Chris\'s case, 11-18 14:24Z, replayed after E45', () => {
  it('linked to the parked Corolla; later he leaves in another car: the route is HELD, never written under the Corolla', async () => {
    // The link arms the Corolla's geofence at its parking spot (E42/E43)...
    expect(await noteParkedLink(COROLLA, { car: true })).toBe('armed');
    await settle();
    // ...the link is let go (E43's parked-link bound); 14 minutes later he drives off in the other car.
    advance(14 * 60_000);
    fake.move({ ...offset(HOME, 400), speedMps: 14 });
    await settle();
    expect(tracking()).toBe(true);
    expect(codes()).toContain('trip.started_geofence');
    for (let i = 0; i < 20; i++) { advance(10_000); await deliver([fix(20, 200)]); }
    // Two fixes at driving speed used to confirm it as the Corolla's and write it under ce4a.
    expect(DB.recordLocation).not.toHaveBeenCalled();
    expect(DB.recordHeldLocation).toHaveBeenCalledTimes(20);
    const holdIds = new Set((DB.recordHeldLocation as jest.Mock).mock.calls.map((c) => c[0]));
    expect([...holdIds]).toHaveLength(1);                      // one session, one hold
    expect([...holdIds][0]).toMatch(/^1c8f5733ce4a:\d+$/);
    // He parks somewhere else; five minutes without driving speed.
    advance(10_000); await deliver([fix(0, 5)]);
    advance(5 * 60_000 + 1000); await deliver([fix(0, 2)]);
    await settle();
    expect(tracking()).toBe(false);
    expect(DB.closeRouteHold).toHaveBeenCalledTimes(1);       // pending: the board's log decides (routeHolds.test.ts)
    expect(DB.recordLocation).not.toHaveBeenCalled();         // the parked spot is held with the route
    const ended = trip().find((r) => r.code === 'trip.ended')!;
    expect(ended.message).toMatch(/^Route recording ended \(the car stopped\): 2\d fixes held until the board's log confirms the car drove$/);
    expect(ended.detail).toContain('engine_heard=false');
    expect(ended.detail).toContain('geofence_moves=no');
  });

  it('the same departure in the Corolla itself: the phone reaches the board 90 s in, and the route is the car\'s from its start', async () => {
    expect(await noteParkedLink(COROLLA, { car: true })).toBe('armed');
    await settle();
    advance(14 * 60_000);
    fake.move({ ...offset(HOME, 400), speedMps: 14 });
    await settle();
    for (let i = 0; i < 9; i++) { advance(10_000); await deliver([fix(15, 150)]); }
    expect(DB.recordHeldLocation).toHaveBeenCalledTimes(9);
    await startTracking(COROLLA);                              // ENGINE_RUNNING frames over the background link (E43)
    await settle();
    expect(DB.releaseRouteHold).toHaveBeenCalledTimes(1);
    advance(10_000); await deliver([fix(15, 150)]);
    expect(DB.recordLocation).toHaveBeenCalledTimes(1);
    expect(DB.recordHeldLocation).toHaveBeenCalledTimes(9);
  });
});
