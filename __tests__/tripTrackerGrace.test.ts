/**
 * Background location must stop after the drive is over - including after the
 * app has been killed and relaunched by iOS - and (build 46) must keep going
 * while the drive is NOT over, whatever the BLE link does.
 *
 * ⚠️ noteLinkLost() WAS A NO-OP ON THE PATH THAT MATTERS. Its guard was
 * `if (!sub || graceTimer) return`, and `sub` is only the FOREGROUND watcher.
 * With "Always" granted, startTracking takes the background branch, `sub`
 * stays null, and the link-lost grace was never armed - so background GPS
 * recording had no terminator once the board stopped talking (W2-054).
 *
 * ⚠️ AND A TIMER CANNOT OUTLIVE THE PROCESS. iOS persists the
 * startLocationUpdatesAsync registration across launches and relaunches the
 * app into the task to deliver fixes; the JS timer is gone by then. The
 * backstop deadline therefore lives in AsyncStorage and the task enforces it.
 *
 * Build 46 (docs/PLAN_TRIPS_2026-10-02.md): the decisions are
 * domain/routeSession.ts's, tested there; these tests hold the ADAPTER -
 * storage, the two tasks, parking and the geofence - to them.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

// The handlers are captured from the mock's calls: imports are hoisted above
// any test-file variable, so the factory cannot write into one.
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));

jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted', canAskAgain: true })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startGeofencingAsync: jest.fn(async () => {}),
  hasStartedGeofencingAsync: jest.fn(async () => false),
  stopGeofencingAsync: jest.fn(async () => {}),
  Accuracy: { Balanced: 3 },
  ActivityType: { AutomotiveNavigation: 2 },
  GeofencingEventType: { Enter: 1, Exit: 2 },
}));

// E45: recordHeldLocation is where a session that has not heard the board's engine writes its fixes, and the hold's
// close/reject are what its stop does with them; no other route table is modelled here (routeHolds reads fall back
// to "unknown", which keeps every geofence and session these tests drive).
jest.mock('../src/db', () => ({
  recordLocation: jest.fn(async () => {}),
  recordHeldLocation: jest.fn(async () => {}),
  closeRouteHold: jest.fn(async () => {}),
  rejectRouteHold: jest.fn(async () => true),
  releaseRouteHold: jest.fn(async () => ({ copied: 0, fromS: 0 })),
}));
// E42: the tracker now writes its lifecycle to app_events; this file's database
// mock has no app_events, so the log is a stub here (tripRearmFromLink.test.ts
// checks what is written).
jest.mock('../src/lib/eventLog', () => ({ logEvent: jest.fn(), logError: jest.fn() }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as DB from '../src/db';
import {
  _resetTripTrackerForTests, endDrive, forgetDevice, forgetRoutes, GEOFENCE_TASK, LINK_LOST_DEADLINE_KEY, LINK_LOST_GRACE_MS,
  noteLinkLost, noteLinkUp, routePermission, startTracking, stopTracking, tracking,
} from '../src/lib/tripTracker';
import { PROBATION_MS, STATIONARY_STOP_MS } from '../src/domain/routeSession';

const stop = Location.stopLocationUpdatesAsync as jest.Mock;
const startBg = Location.startLocationUpdatesAsync as jest.Mock;
const geofence = Location.startGeofencingAsync as jest.Mock;
const record = DB.recordLocation as jest.Mock;
// Captured once at import, before beforeEach's clearAllMocks wipes the calls.
const defined = (TaskManager.defineTask as jest.Mock).mock.calls;
const locationTask = defined.find((c) => c[0] === 'batterybuddy-location')?.[1] as (arg: any) => Promise<void>;
const geofenceTask = defined.find((c) => c[0] === GEOFENCE_TASK)?.[1] as (arg: any) => Promise<void>;

let lat = 33.0767;
/** A location as iOS delivers it: `metres` north of the last, at `speed` m/s. */
function loc(speed: number, metres = 0, at = Date.now()) {
  lat += metres / 111_320;
  return { timestamp: at, coords: { latitude: lat, longitude: -96.7845, accuracy: 10, speed, altitude: 30 } };
}

/** Let the tracker's serial queue and AsyncStorage settle. */
async function settle() { for (let i = 0; i < 40; i++) await Promise.resolve(); }

beforeEach(async () => {
  await stopTracking();
  await AsyncStorage.clear();
  _resetTripTrackerForTests();
  jest.clearAllMocks();
  lat = 33.0767;
});

afterEach(() => { jest.useRealTimers(); });
afterAll(() => { _resetTripTrackerForTests(); });

const ENTER = (id: string) => geofenceTask({ data: { eventType: 1, region: { identifier: id } }, error: null });
const EXIT = (id: string) => geofenceTask({ data: { eventType: 2, region: { identifier: id } }, error: null });

/** An engine session that has driven: startTracking + two driving fixes. */
async function driving() {
  await startTracking('d');
  await locationTask({ data: { locations: [loc(14), loc(15, 150)] }, error: null });
}

it('the board lost while NOT driving ends the session at once (a bench board, a parked car)', async () => {
  await startTracking('d');
  expect(startBg).toHaveBeenCalled();
  noteLinkLost();
  await settle();
  expect(stop).toHaveBeenCalled();
  expect(tracking()).toBe(false);
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).toBeNull();
});

it('the board lost mid-drive: the route carries on, and a backstop deadline is stored that survives the process', async () => {
  await driving();
  const before = Date.now();
  noteLinkLost();
  await settle();
  expect(stop).not.toHaveBeenCalled();
  const v = Number(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY));
  expect(v).toBeGreaterThanOrEqual(before + LINK_LOST_GRACE_MS);
  expect(v).toBeLessThanOrEqual(Date.now() + LINK_LOST_GRACE_MS);
  // ...and fixes keep being recorded without the board.
  record.mockClear();
  await locationTask({ data: { locations: [loc(16, 160)] }, error: null });
  expect(record).toHaveBeenCalledTimes(1);
});

it('does not move a backstop already granted (a reconnect storm calls it repeatedly)', async () => {
  await driving();
  await AsyncStorage.setItem(LINK_LOST_DEADLINE_KEY, '123456789');
  noteLinkLost();
  await settle();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).toBe('123456789');
});

it('the relaunched task stops itself once the backstop has passed, recording nothing', async () => {
  await AsyncStorage.setItem('trip.activeDevice', 'd');
  await AsyncStorage.setItem(LINK_LOST_DEADLINE_KEY, String(Date.now() - 1000));
  expect(locationTask).toBeDefined();
  await locationTask({ data: { locations: [loc(20)] }, error: null });
  expect(stop).toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem('trip.activeDevice')).toBeNull();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).toBeNull();
});

it('a relaunched task for a registration from before build 46 keeps recording while the backstop is ahead', async () => {
  await AsyncStorage.setItem('trip.activeDevice', 'd');
  await AsyncStorage.setItem(LINK_LOST_DEADLINE_KEY, String(Date.now() + 60_000));
  await locationTask({ data: { locations: [loc(20)] }, error: null });
  expect(stop).not.toHaveBeenCalled();
  expect(record).toHaveBeenCalledTimes(1);
});

it('noteLinkUp clears the backstop, so a drive that reconnects is not cut short', async () => {
  await driving();
  noteLinkLost();
  await settle();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).not.toBeNull();
  noteLinkUp();
  await settle();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).toBeNull();
  expect(stop).not.toHaveBeenCalled();
});

it('stopTracking clears the backstop too, and parks nothing', async () => {
  await driving();
  noteLinkLost();
  await settle();
  await stopTracking();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).toBeNull();
  expect(await AsyncStorage.getItem('trip.parked')).toBeNull();
  expect(geofence).not.toHaveBeenCalled();
});

it('engine off ends the drive: the car is parked where the phone is, and that spot becomes the next drive\'s geofence', async () => {
  await driving();
  await endDrive();
  expect(stop).toHaveBeenCalled();
  const parked = JSON.parse((await AsyncStorage.getItem('trip.parked'))!);
  expect(parked.d.armed).toBe(true);
  expect(geofence).toHaveBeenCalledWith(GEOFENCE_TASK, [expect.objectContaining({
    identifier: 'park:d', notifyOnExit: true, notifyOnEnter: true, radius: 150,
  })]);
});

it('no "Always": the drive records in the foreground only and no geofence is ever armed', async () => {
  (Location.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'denied' });
  (Location.requestBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'denied' });
  try {
    expect(await routePermission()).toBe('while-using');
    await startTracking('d');
    expect(startBg).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).toHaveBeenCalled();
    await endDrive();
    expect(geofence).not.toHaveBeenCalled();
  } finally {
    (Location.getBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted' });
    (Location.requestBackgroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted' });
  }
});

it('E41: the in-drive request is still the fallback - When In Use asked once per process, through the shared askLocation', async () => {
  (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'undetermined', canAskAgain: true });
  (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'denied' });
  try {
    await startTracking('d');
    expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    // Refused: nothing records, in the background or the foreground.
    expect(startBg).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(tracking()).toBe(false);
    // The engine signal arrives twice a second: the prompt is not shown again in this process.
    await startTracking('d');
    expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
  } finally {
    (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted', canAskAgain: true });
    (Location.requestForegroundPermissionsAsync as jest.Mock).mockResolvedValue({ status: 'granted' });
  }
});

it('another board\'s signals never touch this board\'s drive', async () => {
  await ENTER('park:L');
  await EXIT('park:L');
  await locationTask({ data: { locations: [loc(9), loc(10, 100), loc(11, 110)] }, error: null });
  noteLinkUp('F');                     // the bench Falcon connects
  await endDrive('F');                 // and reports its engine off
  await settle();
  expect(tracking()).toBe(true);       // Lukesmobile's drive is untouched
  expect(stop).not.toHaveBeenCalled();
  await endDrive('L');                 // its own board ends it
  expect(stop).toHaveBeenCalled();
});

describe('a drive started at the parked spot\'s geofence (app not open)', () => {
  it('a walk away from the car records nothing, and stops once probation lapses', async () => {
    const now = jest.spyOn(Date, 'now');
    const t0 = 1_800_000_000_000;
    now.mockReturnValue(t0);
    try {
      await ENTER('park:d');
      await EXIT('park:d');
      expect(startBg).toHaveBeenCalled();
      expect(tracking()).toBe(true);
      await locationTask({ data: { locations: [loc(1.4, 0, t0), loc(1.5, 90, t0 + 60_000)] }, error: null });
      expect(record).not.toHaveBeenCalled();
      now.mockReturnValue(t0 + PROBATION_MS + 1);
      await locationTask({ data: { locations: [loc(1.3, 80, t0 + PROBATION_MS)] }, error: null });
      expect(record).not.toHaveBeenCalled();
      expect(stop).toHaveBeenCalled();
      expect(tracking()).toBe(false);
    } finally { now.mockRestore(); }
  });

  // ⚠️ E45 CHANGED THIS PIN DELIBERATELY: the held-back start used to be written under the board here, on speed
  // alone, and that is how another car's drives became the Silverback Corolla's (E44). It is now written ASIDE, to
  // the session's hold, until the board's engine is heard (the next test) or its log decides (routeHolds).
  it('driving away: what was held back is written once it is clearly a drive - aside, until the engine says it is this car', async () => {
    const held = DB.recordHeldLocation as jest.Mock;
    await ENTER('park:d');
    await EXIT('park:d');
    await locationTask({ data: { locations: [loc(3), loc(9, 90)] }, error: null });
    expect(held).not.toHaveBeenCalled();                       // one fast fix is not enough
    await locationTask({ data: { locations: [loc(11, 110)] }, error: null });
    expect(held).toHaveBeenCalledTimes(3);                     // the start of the drive is kept, held
    expect(record).not.toHaveBeenCalled();                     // and nothing is under the board yet
  });

  it('E45: the board\'s engine heard mid-route releases what was held to the board, and later fixes go straight to it', async () => {
    const held = DB.recordHeldLocation as jest.Mock;
    const release = DB.releaseRouteHold as jest.Mock;
    await ENTER('park:d');
    await EXIT('park:d');
    await locationTask({ data: { locations: [loc(9), loc(10, 100), loc(11, 110)] }, error: null });
    expect(held).toHaveBeenCalledTimes(3);
    await startTracking('d');                                  // the phone reached the board in the car, 73-264 s in (E42)
    await settle();
    expect(release).toHaveBeenCalledTimes(1);
    expect(release.mock.calls[0][0]).toMatch(/^d:\d+$/);       // the session's hold
    await locationTask({ data: { locations: [loc(12, 120)] }, error: null });
    expect(record).toHaveBeenCalledTimes(1);
    expect(held).toHaveBeenCalledTimes(3);
  });

  it('an enter event, a foreign region, or a session already running does nothing', async () => {
    await ENTER('park:d');
    await EXIT('something-else');
    expect(startBg).not.toHaveBeenCalled();
    await startTracking('d');
    startBg.mockClear();
    await EXIT('park:d');
    expect(startBg).not.toHaveBeenCalled();
  });

  it('opening the app away from the car is NOT a departure (Expo restates "outside" as an Exit on every launch)', async () => {
    await EXIT('park:d');                      // no "inside" known: a restatement
    await EXIT('park:d');
    expect(startBg).not.toHaveBeenCalled();
    expect(tracking()).toBe(false);
  });
});

describe('the build 46 review: every way a session could outlive its drive', () => {
  it('a session restored after the app was killed is not "connected" - it stops once the car has stopped', async () => {
    const now = jest.spyOn(Date, 'now');
    const t0 = 1_800_000_000_000;
    now.mockReturnValue(t0);
    try {
      await driving();                          // linked, driving
      _resetTripTrackerForTests();              // the process dies; the stored session survives
      now.mockReturnValue(t0 + STATIONARY_STOP_MS + 60_000);
      await locationTask({ data: { locations: [loc(0, 0, t0 + STATIONARY_STOP_MS + 60_000)] }, error: null });
      expect(tracking()).toBe(false);
      expect(stop).toHaveBeenCalled();
    } finally { now.mockRestore(); }
  });

  it('fixes arriving with no session stop the OS registration, whoever started it', async () => {
    _resetTripTrackerForTests();                // a fresh process: backgrounded is false
    await locationTask({ data: { locations: [loc(10)] }, error: null });
    expect(stop).toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('an engine run that never drove does not disarm the car\'s parked spot', async () => {
    const spot = { epochS: 1, lat: 33, lng: -96, armed: true };
    await AsyncStorage.setItem('trip.parked', JSON.stringify({ d: spot }));
    await startTracking('d');
    await locationTask({ data: { locations: [loc(0), loc(0.3, 1)] }, error: null });
    await endDrive('d');
    expect(JSON.parse((await AsyncStorage.getItem('trip.parked'))!).d).toEqual(spot);
  });

  it('a restored session whose watcher died gets its updates restarted when the engine is heard', async () => {
    await driving();
    _resetTripTrackerForTests();
    (Location.hasStartedLocationUpdatesAsync as jest.Mock).mockResolvedValueOnce(false);
    startBg.mockClear();
    await startTracking('d');
    expect(startBg).toHaveBeenCalled();
    expect(tracking()).toBe(true);
  });

  it('sign-out forgets every parked spot and stops geofencing', async () => {
    await driving();
    await endDrive('d');
    (Location.hasStartedGeofencingAsync as jest.Mock).mockResolvedValueOnce(true);
    await forgetRoutes();
    expect(await AsyncStorage.getItem('trip.parked')).toBeNull();
    expect(Location.stopGeofencingAsync).toHaveBeenCalledWith(GEOFENCE_TASK);
    expect(tracking()).toBe(false);
  });
});

describe('the second review', () => {
  it('a "linked" session that hears no engine signal for 5 minutes is treated as lost - and ended, not having driven', async () => {
    const now = jest.spyOn(Date, 'now');
    const t0 = 1_800_000_000_000;
    now.mockReturnValue(t0);
    try {
      await startTracking('A');                 // car A idling, connected
      now.mockReturnValue(t0 + 6 * 60_000);     // the phone switched to car B; A says nothing more
      await locationTask({ data: { locations: [loc(0, 0, t0 + 6 * 60_000)] }, error: null });
      expect(tracking()).toBe(false);
      expect(stop).toHaveBeenCalled();
    } finally { now.mockRestore(); }
  });

  it('two cars\' geofence events at once: neither loses its "inside" (one key per car)', async () => {
    await Promise.all([ENTER('park:L'), ENTER('park:F')]);
    await EXIT('park:L');
    expect(startBg).toHaveBeenCalled();         // L's departure was recognised
  });

  it('archiving a car forgets its parked spot and leaves the other car armed', async () => {
    await AsyncStorage.setItem('trip.parked', JSON.stringify({
      L: { epochS: 2, lat: 33, lng: -96, armed: true }, F: { epochS: 1, lat: 34, lng: -97, armed: true },
    }));
    await forgetDevice('L');
    const parked = JSON.parse((await AsyncStorage.getItem('trip.parked'))!);
    expect(Object.keys(parked)).toEqual(['F']);
    expect(geofence).toHaveBeenLastCalledWith(GEOFENCE_TASK, [expect.objectContaining({ identifier: 'park:F' })]);
  });

  it('a stale restored session is ended before a new driving fix can revive it - and parks nowhere, never having seen the car stop', async () => {
    const now = jest.spyOn(Date, 'now');
    const t0 = 1_800_000_000_000;
    now.mockReturnValue(t0);
    try {
      await driving();
      noteLinkLost();
      await settle();
      _resetTripTrackerForTests();              // the app dies, the session is stored
      now.mockReturnValue(t0 + 2 * 3600_000);   // two hours later the OS delivers a driving fix
      record.mockClear();
      await locationTask({ data: { locations: [loc(20, 200, t0 + 2 * 3600_000)] }, error: null });
      expect(tracking()).toBe(false);
      expect(record).not.toHaveBeenCalled();
      expect(geofence).not.toHaveBeenCalled();
    } finally { now.mockRestore(); }
  });
});
