/**
 * Background location must stop after the monitor goes quiet - including after
 * the app has been killed and relaunched by iOS.
 *
 * ⚠️ noteLinkLost() WAS A NO-OP ON THE PATH THAT MATTERS. Its guard was
 * `if (!sub || graceTimer) return`, and `sub` is only the FOREGROUND watcher.
 * With "Always" granted, startTracking takes the background branch, `sub`
 * stays null, and the link-lost grace was never armed - so background GPS
 * recording had no terminator once the board stopped talking (W2-054).
 *
 * ⚠️ AND A setTimeout CANNOT OUTLIVE THE PROCESS. iOS persists the
 * startLocationUpdatesAsync registration across launches and relaunches the
 * app into the task to deliver fixes; the JS timer is gone by then. The
 * deadline therefore lives in AsyncStorage and the task itself enforces it.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

// The handler is captured from the mock's calls: imports are hoisted above any
// test-file variable, so the factory cannot write into one.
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
  Accuracy: { Balanced: 3 },
  ActivityType: { AutomotiveNavigation: 2 },
}));

jest.mock('../src/db', () => ({ recordLocation: jest.fn(async () => {}) }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as DB from '../src/db';
import {
  LINK_LOST_DEADLINE_KEY, LINK_LOST_GRACE_MS, noteLinkLost, noteLinkUp, startTracking, stopTracking,
} from '../src/lib/tripTracker';

const stop = Location.stopLocationUpdatesAsync as jest.Mock;
const record = DB.recordLocation as jest.Mock;
// Captured once at import, before beforeEach's clearAllMocks wipes the calls.
const taskHandler = (TaskManager.defineTask as jest.Mock).mock.calls[0]?.[1] as
  ((arg: any) => Promise<void>) | undefined;

const FIX = {
  timestamp: Date.now(),
  coords: { latitude: 51.5, longitude: -0.12, accuracy: 10, speed: 20, altitude: 30 },
};

beforeEach(async () => {
  await stopTracking();
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

afterEach(() => { jest.useRealTimers(); });

/** Let the awaited AsyncStorage / Location promises behind a timer settle. */
async function flush() { for (let i = 0; i < 10; i++) await Promise.resolve(); }

it('arms the grace on the background path and stops location when it expires', async () => {
  jest.useFakeTimers();
  await startTracking('d');
  expect(Location.startLocationUpdatesAsync).toHaveBeenCalled();
  noteLinkLost();
  jest.advanceTimersByTime(LINK_LOST_GRACE_MS);
  await flush();
  expect(stop).toHaveBeenCalled();
});

it('writes a deadline that survives the process', async () => {
  await startTracking('d');
  const before = Date.now();
  noteLinkLost();
  await flush();
  const v = Number(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY));
  expect(v).toBeGreaterThanOrEqual(before + LINK_LOST_GRACE_MS);
  expect(v).toBeLessThanOrEqual(Date.now() + LINK_LOST_GRACE_MS);
});

it('does not shorten a grace already granted (a reconnect storm calls it repeatedly)', async () => {
  await startTracking('d');
  await AsyncStorage.setItem(LINK_LOST_DEADLINE_KEY, '123456789');
  noteLinkLost();
  await flush();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).toBe('123456789');
});

it('the relaunched task stops itself once the deadline has passed, recording nothing', async () => {
  await AsyncStorage.setItem('trip.activeDevice', 'd');
  await AsyncStorage.setItem(LINK_LOST_DEADLINE_KEY, String(Date.now() - 1000));
  expect(taskHandler).toBeDefined();
  await taskHandler!({ data: { locations: [FIX] }, error: null });
  expect(stop).toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem('trip.activeDevice')).toBeNull();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).toBeNull();
});

it('the task keeps recording while the deadline is still ahead', async () => {
  await AsyncStorage.setItem('trip.activeDevice', 'd');
  await AsyncStorage.setItem(LINK_LOST_DEADLINE_KEY, String(Date.now() + 60_000));
  await taskHandler!({ data: { locations: [FIX] }, error: null });
  expect(stop).not.toHaveBeenCalled();
  expect(record).toHaveBeenCalledTimes(1);
});

it('noteLinkUp clears the deadline, so a drive that reconnects is not cut short', async () => {
  jest.useFakeTimers();
  await startTracking('d');
  noteLinkLost();
  await flush();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).not.toBeNull();
  noteLinkUp();
  await flush();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).toBeNull();
  jest.advanceTimersByTime(LINK_LOST_GRACE_MS);
  await flush();
  expect(stop).not.toHaveBeenCalled();
});

it('stopTracking clears the deadline too', async () => {
  await startTracking('d');
  noteLinkLost();
  await flush();
  await stopTracking();
  expect(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)).toBeNull();
});
