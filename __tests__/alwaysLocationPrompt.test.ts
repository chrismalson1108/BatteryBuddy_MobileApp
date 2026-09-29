/**
 * Chris, 2026-09-28: "ask for always-on location permission" - after a fix
 * that did ask, the OS still never showed the sheet.
 *
 * iOS shows no permission prompt to an app that is not on screen, and the only
 * caller of startTracking is the telemetry handler on ENGINE_RUNNING - which,
 * for a phone pocketed before the key turned, runs in the background. These
 * pin that a background request is never spent, and that coming on screen
 * mid-drive is when "Always" is offered.
 */
let mockAppState = 'background';
let mockListener: ((s: string) => void) | null = null;

jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}), removeItem: jest.fn(async () => {}),
}));
jest.mock('../src/db', () => ({ recordLocation: jest.fn(async () => {}) }));

const mockPerms = { fg: 'granted', bg: 'undetermined' };
const mockL = {
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: mockPerms.fg, canAskAgain: true })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: mockPerms.fg })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: mockPerms.bg })),
  requestBackgroundPermissionsAsync: jest.fn(async () => { mockPerms.bg = 'granted'; return { status: 'granted' }; }),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  Accuracy: { Balanced: 3 }, ActivityType: { AutomotiveNavigation: 2 },
};
jest.mock('expo-location', () => mockL);

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AppState } = require('react-native');
Object.defineProperty(AppState, 'currentState', { get: () => mockAppState, configurable: true });
jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: (s: string) => void) => {
  mockListener = fn; return { remove() {} };
}) as any);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const tracker = require('../src/lib/tripTracker');
const flush = () => new Promise((r) => setImmediate(r));

beforeEach(async () => {
  await tracker.stopTracking();
  jest.clearAllMocks();
});

test('an engine start with the app in a pocket does not spend the Always request', async () => {
  mockAppState = 'background';
  mockPerms.bg = 'undetermined';
  await tracker.startTracking('dev1');
  expect(mockL.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
  // It still records what it can with When in Use.
  expect(mockL.watchPositionAsync).toHaveBeenCalledTimes(1);
  expect(mockL.startLocationUpdatesAsync).not.toHaveBeenCalled();
});

test('opening the app mid-drive offers Always and moves the drive to the background task', async () => {
  mockAppState = 'background';
  mockPerms.fg = 'granted';
  mockPerms.bg = 'undetermined';
  await tracker.startTracking('dev1');
  expect(mockL.watchPositionAsync).toHaveBeenCalledTimes(1);
  mockAppState = 'active';
  mockListener!('active');
  await flush(); await flush(); await flush();
  expect(mockL.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(mockL.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  expect(tracker.tracking()).toBe(true);
});

test('a foreground-denied user is not prompted from the background either', async () => {
  mockAppState = 'background';
  mockPerms.fg = 'undetermined';
  await tracker.startTracking('dev2');
  expect(mockL.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  expect(tracker.tracking()).toBe(false);
  // ...and is asked the moment the app is on screen with the engine running.
  mockAppState = 'active';
  await tracker.startTracking('dev2');
  expect(mockL.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
});
