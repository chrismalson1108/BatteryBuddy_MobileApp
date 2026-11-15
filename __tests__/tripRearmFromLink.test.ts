/**
 * E42: a live link to a PARKED board moves that car's trip-start geofence to
 * where the phone is, and the tracker writes its own lifecycle to app_events.
 *
 * ⚠️ THE GEOFENCE ONLY MOVED AT THE END OF A RECORDED DRIVE. On the Silverback
 * Corolla (1c8f5733ce4a) drives #6-#14 recorded nothing: the armed spot was
 * where an earlier drive ended, the car was parked elsewhere from then on, so
 * no departure was an Exit from the armed region and nothing woke the app.
 *
 * These run the real tracker against test-utils/fakeLocation, which behaves
 * like iOS + Expo: registering restates every region (an Enter or an Exit for
 * where the phone is), and after that only boundary crossings are delivered.
 * The real eventLog runs too, over a database stub that keeps the rows, so the
 * diary assertions see what its rate limiter lets through.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-location', () => require('../test-utils/fakeLocation').sharedFakeLocation().location);
jest.mock('expo-task-manager', () => require('../test-utils/fakeLocation').sharedFakeLocation().taskManager);
jest.mock('../src/db', () => {
  const rows: any[] = [];
  let n = 0;
  return {
    recordLocation: jest.fn(async () => {}),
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
  _resetTripTrackerForTests, armGeofences, endDrive, GEOFENCE_RADIUS_M, GEOFENCE_TASK, noteLinkUp, noteParkedLink,
  REARM_EVERY_MS, REARM_MAX_ACCURACY_M, REARM_RESTATE_MS, REARM_TRIES_PER_LINK, startTracking, stopTracking, tracking,
} from '../src/lib/tripTracker';
import { PROBATION_MS } from '../src/domain/routeSession';
import { HOME, offset, sharedFakeLocation } from '../test-utils/fakeLocation';

const fake = sharedFakeLocation();
const L = fake.location;
const rows = (DB as any).__rows as any[];
const trip = () => rows.filter((r) => r.category === 'trip');
const codes = () => trip().map((r) => r.code);

const CAR = '1c8f5733ce4a';
/** Where the car's geofence was armed by its last RECORDED drive. */
const A = HOME;
/** Where the car really is now, 3 km away, after drives this phone did not record. */
const B = offset(HOME, 3000);

let clock = 1_800_000_000_000;
let nowSpy: jest.SpyInstance;
const advance = (ms: number) => { clock += ms; };

/** Let the tracker's serial queue, AsyncStorage and the fake's deliveries settle. */
async function settle() {
  for (let i = 0; i < 10; i++) {
    await fake.flush();
    await new Promise<void>((r) => setImmediate(r));
  }
}

/** A car whose last recorded drive armed its geofence at A; the phone is at `phoneAt`, iOS monitoring A. */
async function armedAtA(phoneAt = B) {
  await AsyncStorage.setItem('trip.parked', JSON.stringify({ [CAR]: { epochS: 1, lat: A.lat, lng: A.lng, armed: true } }));
  fake.move({ ...phoneAt });
  expect(await armGeofences()).toBe(true);
  await settle();
}

const state = () => AsyncStorage.getItem(`trip.geofenceState.${CAR}`);
const lastRegion = () => {
  const calls = L.startGeofencingAsync.mock.calls;
  return calls.length ? calls[calls.length - 1][1].find((r: any) => r.identifier === `park:${CAR}`) : undefined;
};

beforeEach(async () => {
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  await stopTracking();
  await AsyncStorage.clear();
  _resetTripTrackerForTests();
  fake.reset();
  resetEventLogForTests();
  rows.length = 0;
  clock += 24 * 3600_000;
});
afterEach(() => { nowSpy.mockRestore(); });
afterAll(() => { _resetTripTrackerForTests(); });

describe('a live link to the parked car moves its geofence there', () => {
  it('arms at the phone\'s position, records the phone inside, and the next Exit starts a probation session', async () => {
    await armedAtA();
    expect(await state()).toBe('outside');            // iOS restated A: the phone is 3 km from it

    expect(await noteParkedLink(CAR)).toBe('armed');
    const r = lastRegion()!;
    expect(r).toEqual(expect.objectContaining({ radius: GEOFENCE_RADIUS_M, notifyOnExit: true, notifyOnEnter: true }));
    expect(r.latitude).toBeCloseTo(B.lat, 6);
    expect(r.longitude).toBeCloseTo(B.lng, 6);
    expect(JSON.parse((await AsyncStorage.getItem('trip.parked'))!)[CAR]).toEqual(expect.objectContaining({ armed: true }));
    await settle();                                     // iOS restates B: inside
    expect(await state()).toBe('inside');

    // Later, the car leaves with the app closed: iOS delivers the Exit from B.
    advance(REARM_RESTATE_MS + 3600_000);
    fake.move({ ...offset(B, 400), speedMps: 14 });
    await settle();
    expect(tracking()).toBe(true);
    expect(L.startLocationUpdatesAsync).toHaveBeenCalled();
  });

  it('an "outside" restatement from iOS right after a link arm is not a departure', async () => {
    await armedAtA();
    fake.restateAs(() => 'outside');                   // iOS's coarse estimate disagrees with the fix
    expect(await noteParkedLink(CAR)).toBe('armed');
    await settle();
    expect(tracking()).toBe(false);
    expect(L.startLocationUpdatesAsync).not.toHaveBeenCalled();
  });

  it('does nothing without "Always" - no fix taken, no geofence - and says why', async () => {
    await armedAtA();
    L.startGeofencingAsync.mockClear();
    fake.perms.background = 'denied';
    expect(await noteParkedLink(CAR)).toBe('no-always');
    await settle();
    expect(L.getCurrentPositionAsync).not.toHaveBeenCalled();
    expect(L.startGeofencingAsync).not.toHaveBeenCalled();
    const refused = trip().find((e) => e.code === 'trip.geofence_refused');
    expect(refused).toEqual(expect.objectContaining({ device_id: CAR, detail: expect.stringContaining('location=while-using') }));
  });

  it('does nothing with a poor fix, and says so', async () => {
    await armedAtA();
    L.startGeofencingAsync.mockClear();
    fake.phone.accuracyM = REARM_MAX_ACCURACY_M + 30;
    expect(await noteParkedLink(CAR)).toBe('poor-fix');
    expect(L.startGeofencingAsync).not.toHaveBeenCalled();
    expect(codes()).toContain('trip.geofence_skipped');
  });

  it('does nothing with a stale cached fix', async () => {
    await armedAtA();
    L.startGeofencingAsync.mockClear();
    L.getCurrentPositionAsync.mockResolvedValueOnce({
      timestamp: clock - 10 * 60_000,
      coords: { latitude: B.lat, longitude: B.lng, accuracy: 5, speed: 0, altitude: 0, altitudeAccuracy: 0, heading: 0 },
    });
    expect(await noteParkedLink(CAR)).toBe('poor-fix');
    expect(L.startGeofencingAsync).not.toHaveBeenCalled();
  });

  it('does nothing mid-drive: no fix while a session is recording', async () => {
    await armedAtA();
    await startTracking(CAR);
    L.startGeofencingAsync.mockClear();
    expect(await noteParkedLink(CAR)).toBe('busy');
    expect(L.getCurrentPositionAsync).not.toHaveBeenCalled();
    expect(L.startGeofencingAsync).not.toHaveBeenCalled();
  });

  it('does nothing when the fix is at driving speed, whatever the board\'s flag says', async () => {
    await armedAtA();
    L.startGeofencingAsync.mockClear();
    fake.phone.speedMps = 15;
    expect(await noteParkedLink(CAR)).toBe('moving');
    expect(L.startGeofencingAsync).not.toHaveBeenCalled();
  });

  it('a drive that begins while the fix is being taken wins: nothing is moved', async () => {
    await armedAtA();
    L.startGeofencingAsync.mockClear();
    let release!: () => void;
    L.getCurrentPositionAsync.mockImplementationOnce(() => new Promise((res) => {
      release = () => res({ timestamp: clock, coords: { latitude: B.lat, longitude: B.lng, accuracy: 5, speed: 0, altitude: 0, altitudeAccuracy: 0, heading: 0 } });
    }));
    const pending = noteParkedLink(CAR);
    await settle();
    await startTracking(CAR);
    release();
    expect(await pending).toBe('busy');
    expect(L.startGeofencingAsync).not.toHaveBeenCalled();
  });

  it('a board this phone has never seen drive (a bench board) is not armed from a link', async () => {
    fake.move({ ...B });
    expect(await noteParkedLink('benchboard01')).toBe('never-driven');
    expect(L.getCurrentPositionAsync).not.toHaveBeenCalled();
    expect(L.startGeofencingAsync).not.toHaveBeenCalled();
  });

  it('already armed here with the phone inside: a fix, but no re-registration', async () => {
    await armedAtA(A);                                  // the phone is at the armed spot
    expect(await state()).toBe('inside');
    L.startGeofencingAsync.mockClear();
    fake.move({ ...offset(A, 20) });
    expect(await noteParkedLink(CAR)).toBe('in-place');
    expect(L.getCurrentPositionAsync).toHaveBeenCalledTimes(1);
    expect(L.startGeofencingAsync).not.toHaveBeenCalled();
  });
});

describe('the rate limit', () => {
  it('once it has armed: not again on this connection, and not within REARM_EVERY_MS on the next', async () => {
    await armedAtA();
    expect(await noteParkedLink(CAR)).toBe('armed');
    expect(await noteParkedLink(CAR)).toBe('rate-limited');          // the next frame, 0.5 s later
    advance(REARM_EVERY_MS + 1);
    expect(await noteParkedLink(CAR)).toBe('rate-limited');          // same connection, done
    noteLinkUp(CAR);                                                  // a reconnect...
    advance(-REARM_EVERY_MS);                                         // ...within REARM_EVERY_MS of the attempt
    expect(await noteParkedLink(CAR)).toBe('rate-limited');
    advance(REARM_EVERY_MS + 1);
    expect(await noteParkedLink(CAR)).toBe('in-place');              // looked again: still here
    expect(L.getCurrentPositionAsync).toHaveBeenCalledTimes(2);
  });

  it('a phone that cannot get a good fix tries REARM_TRIES_PER_LINK times per connection, REARM_EVERY_MS apart', async () => {
    await armedAtA();
    fake.phone.accuracyM = 200;
    for (let i = 0; i < REARM_TRIES_PER_LINK; i++) {
      expect(await noteParkedLink(CAR)).toBe('poor-fix');
      expect(await noteParkedLink(CAR)).toBe('rate-limited');
      advance(REARM_EVERY_MS);
    }
    expect(await noteParkedLink(CAR)).toBe('rate-limited');          // given up for this connection
    expect(L.getCurrentPositionAsync).toHaveBeenCalledTimes(REARM_TRIES_PER_LINK);
    noteLinkUp(CAR);
    expect(await noteParkedLink(CAR)).toBe('poor-fix');              // a new connection tries again
  });

  it('two attempts never overlap', async () => {
    await armedAtA();
    const first = noteParkedLink(CAR);
    expect(await noteParkedLink(CAR)).toBe('busy');
    expect(await first).toBe('armed');
  });
});

describe('the tracker\'s diary (app_events, category trip)', () => {
  it('a drive: started by the engine, ended with its fix count, and the geofence armed where it parked', async () => {
    await startTracking(CAR);
    const deliver = fake.task('batterybuddy-location')!;
    let lat = B.lat;
    const loc = (speed: number, metresNorth: number) => {
      lat += metresNorth / 111_320;
      return { timestamp: clock, coords: { latitude: lat, longitude: B.lng, accuracy: 8, speed, altitude: 0 } };
    };
    await deliver({ data: { locations: [loc(14, 0), loc(15, 150), loc(16, 160)] }, error: null });
    await endDrive(CAR);
    await settle();
    expect(codes()).toEqual(['trip.started_engine', 'trip.ended', 'trip.geofence_armed']);
    const [started, ended, armed] = trip();
    expect(started).toEqual(expect.objectContaining({ severity: 'info', device_id: CAR, detail: 'location=always' }));
    expect(ended.message).toBe('Route recording ended (the board said the engine stopped): 3 fixes recorded');
    expect(ended.detail).toContain('started_by=engine');
    expect(ended.detail).toContain('geofence_moves=yes');
    expect(armed.detail).toContain('source=park');
  });

  it('a walk away from the parked car: started by the geofence on probation, ended with no fixes', async () => {
    await armedAtA(A);
    advance(REARM_RESTATE_MS);
    fake.move({ ...offset(A, 300), speedMps: 1.4 });                 // walked out of the region
    await settle();
    expect(tracking()).toBe(true);
    advance(PROBATION_MS + 1);
    await fake.task('batterybuddy-location')!({
      data: { locations: [{ timestamp: clock, coords: { latitude: offset(A, 400).lat, longitude: A.lng, accuracy: 8, speed: 1.3, altitude: 0 } }] },
      error: null,
    });
    await settle();
    expect(tracking()).toBe(false);
    expect(codes()).toEqual(['trip.started_geofence', 'trip.ended']);
    expect(trip()[1].message).toBe('Route recording ended (probation lapsed: never reached driving speed): 0 fixes recorded');
    expect(trip()[1].detail).toContain('started_by=geofence');
  });

  it('a geofence moved by a link says from where to where, and how sure the fix was', async () => {
    await armedAtA();
    await noteParkedLink(CAR);
    const armed = trip().find((e) => e.code === 'trip.geofence_armed');
    expect(armed.message).toBe('Trip-start geofence moved 3.0 km to where this phone is connected to the parked car');
    expect(armed.detail).toMatch(/^source=link moved_m=(299\d|300\d) accuracy_m=10$/);
  });

  it('a start refused for permission says the permission state, once, however many engine frames ask', async () => {
    fake.perms.foreground = 'denied';
    for (let i = 0; i < 20; i++) { await startTracking(CAR); advance(500); }
    await settle();
    const refused = trip().filter((e) => e.code === 'trip.start_refused');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toEqual(expect.objectContaining({ severity: 'warning', device_id: CAR }));
    expect(refused[0].detail).toMatch(/^location=(denied|unavailable)/);
    expect(tracking()).toBe(false);
  });

  it('a geofence departure refused for "Always" says so', async () => {
    await armedAtA(A);
    fake.perms.background = 'denied';
    advance(REARM_RESTATE_MS);
    fake.move({ ...offset(A, 400), speedMps: 14 });
    await settle();
    expect(tracking()).toBe(false);
    const refused = trip().find((e) => e.code === 'trip.start_refused');
    expect(refused.detail).toContain('location=while-using');
  });

  it('is rate-limited: the same refusal on a later attempt is held back, and counted', async () => {
    await armedAtA();
    fake.perms.background = 'denied';
    expect(await noteParkedLink(CAR)).toBe('no-always');
    advance(REARM_EVERY_MS);
    expect(await noteParkedLink(CAR)).toBe('no-always');
    advance(REARM_EVERY_MS);
    expect(await noteParkedLink(CAR)).toBe('no-always');
    await settle();
    expect(trip().filter((e) => e.code === 'trip.geofence_refused')).toHaveLength(1);
  });

  it('a whole drive is a handful of rows, not one per frame', async () => {
    await armedAtA();
    for (let i = 0; i < 50; i++) { await noteParkedLink(CAR); advance(500); }   // parked, linked, 25 s of frames
    for (let i = 0; i < 50; i++) { await startTracking(CAR); advance(500); }    // the engine runs
    await endDrive(CAR);
    for (let i = 0; i < 50; i++) { await noteParkedLink(CAR); advance(500); }   // parked again
    await settle();
    expect(trip().length).toBeLessThanOrEqual(4);
  });
});
