/**
 * E46 P7, the string inventory (spec C.8 step 2; the E30 / E37 method): nothing the app printed before the redesign is
 * gone without a reason, and the iPad drops nothing the phone shows.
 *
 * Every screen is rendered at 390 x 844 and 1032 x 1376 with every disclosure open, on the fixture store and a fixed
 * clock (test-utils/e46Strings.ts), and its strings are compared with the committed render of 3f57e5b, the commit the
 * redesign started from. To remake that "before": a detached worktree of 3f57e5b with its own npm ci, this file and
 * test-utils/e46Strings.ts copied in, then
 *   TZ=America/Chicago E46_STRINGS_OUT=<path> npx jest e46StringInventory
 * (3f57e5b has no time-zone pin of its own). It is not remade when the app changes: a string a later change removes is
 * listed in GONE with what replaced it.
 *
 * ⚠️ WHAT IT DOES NOT SEE: confirmations (Alert.alert), a title a screen sets itself, text behind a press that is not a
 * disclosure, and data states the scenes do not build. Those are the screens' own tests.
 */
import { FIXED_S, pressLabel, readScene, WIDTHS, type Scene, type SceneStrings } from '../test-utils/e46Strings';
import { act } from 'react-test-renderer';
import * as fs from 'fs';
import * as path from 'path';

jest.setTimeout(300_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
const mockCloud = { configured: true };
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null, isCloudConfigured: () => mockCloud.configured, signOutCloud: async () => {}, ensureSession: async () => null,
}));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
const mockAccount: { current: any } = { current: { kind: 'linked', userId: 'u', email: 'a@b.c' } };
jest.mock('../src/lib/account', () => ({
  accountState: async () => mockAccount.current,
  cloudInventory: async () => ({ vehicles: 2, batteries: 3, cranks: 40, waveforms: 12, ocv: 30, samples: 9000 }),
  signOutIsDestructive: async () => false,
  signInWithPassword: jest.fn(), signUpWithPassword: jest.fn(), startLink: jest.fn(), confirmLink: jest.fn(),
  startSignIn: jest.fn(), confirmSignIn: jest.fn(), signOut: jest.fn(), refreshAndCheckLink: jest.fn(), setPassword: jest.fn(),
}));
jest.mock('../src/lib/firmwareUpdate', () => ({
  ...jest.requireActual('../src/lib/firmwareUpdate'),
  checkForUpdate: jest.fn(async () => ({ state: 'no_releases' })),
  downloadFirmware: jest.fn(async () => { throw new Error('must not download in a render test'); }),
}));
jest.mock('../src/lib/permissions', () => ({
  ...jest.requireActual('../src/lib/permissions'),
  readAllPermissions: jest.fn(async () => ({ bluetooth: 'undetermined', location: 'while-using', notifications: 'denied', camera: 'granted', precise: false })),
}));
jest.mock('../src/lib/export', () => ({ exportCsv: jest.fn(async () => null), exportArchive: jest.fn() }));
jest.mock('../src/lib/tripTracker', () => ({ forgetRoutes: jest.fn(async () => {}) }));
jest.mock('../src/state/linkKeeper', () => ({ ...jest.requireActual('../src/state/linkKeeper'), forgetLinkTarget: jest.fn(async () => {}) }));
jest.mock('../src/lib/crashCapture', () => ({ installCrashCapture: jest.fn() }));
jest.mock('../src/lib/useAskOnceThereIsAReason', () => ({ useAskOnceThereIsAReason: () => {} }));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('expo-updates', () => ({ isEmbeddedLaunch: true, updateId: null, createdAt: null, useUpdates: () => ({ isUpdatePending: false }) }));
jest.mock('expo-router', () => {
  const R = require('react');
  const { Text } = require('react-native');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  // A tab's header and label, and a title a screen sets, are strings a person reads: drawn as text.
  const Screen = ({ options }: any) => R.createElement(R.Fragment, null,
    options?.title ? R.createElement(Text, null, `[title] ${options.title}`) : null,
    options?.tabBarLabel ? R.createElement(Text, null, `[tab] ${options.tabBarLabel}`) : null);
  const Box = ({ children }: any) => children ?? null;
  return {
    __params: params,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
    Stack: Object.assign(Box, { Screen }),
    Tabs: Object.assign(Box, { Screen }),
    Link: Box,
  };
});
// A phone with a radio, so Add a monitor lists what its scan finds.
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { appOwnership: null } }));
let mockScan: (add: (d: any) => void) => Promise<void> = async () => {};
jest.mock('../src/device/bleTransport', () => ({
  BleScanner: class { start(add: (d: any) => void) { return mockScan(add); } stop() {} },
}));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ status: 'granted', canAskAgain: true }),
  getBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  hasServicesEnabledAsync: async () => true,
}));
jest.mock('react-native-maps', () => {
  const R = require('react');
  return {
    __esModule: true,
    default: ({ children }: any) => R.createElement('MapView', null, children),
    Polyline: () => null, Marker: () => null, PROVIDER_DEFAULT: null,
  };
});
jest.mock('expo-camera', () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: true, canAskAgain: true, status: 'granted' }, jest.fn(), jest.fn()],
}));
jest.mock('expo-haptics', () => ({ notificationAsync: jest.fn(), selectionAsync: jest.fn(async () => {}), impactAsync: jest.fn(async () => {}), NotificationFeedbackType: { Success: 0 }, ImpactFeedbackStyle: { Light: 0 } }));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const BEFORE = path.join(__dirname, 'fixtures', 'e46_strings_before.json');
/** Set to a path to write what this tree prints (how the committed "before" was made, on 3f57e5b) instead of comparing. */
const OUT = process.env.E46_STRINGS_OUT;

type Inventory = Record<string, Record<keyof typeof WIDTHS, SceneStrings>>;
const now: Inventory = {};

/* ------------------------------------------------------------------ the fixture data (all made up) */

// ⚠️ THE CLOCK BEFORE ANY MODULE: test-utils/storeFixture reads Date.now() when it loads, so nothing above imports it.
jest.useFakeTimers({ now: FIXED_S * 1000, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
const F = () => require('../test-utils/storeFixture') as typeof import('../test-utils/storeFixture');
const DB = () => require('../src/db') as typeof import('../src/db');
const SE = () => require('../src/domain/sohEstimation') as typeof import('../src/domain/sohEstimation');
const C = () => require('../src/device/contract') as typeof import('../src/device/contract');
const D = 86400;
const id = () => F().FIX.deviceId;

const ROUTE_T = FIXED_S - 3 * D;          // a drive with a route
const PLAIN_T = ROUTE_T - 5 * 3600;       // a drive without one
const NEXT_T = ROUTE_T + 26 * 3600;
let restIds: number[] = [];

const TRACE = [
  { tMs: -20, volts: 12.43, amps: -1 }, { tMs: 0, volts: 11.2, amps: -300 }, { tMs: 12, volts: 7.67, amps: -871 },
  { tMs: 60, volts: 9.9, amps: -600 }, { tMs: 200, volts: 10.3, amps: -350 }, { tMs: 500, volts: 10.4, amps: -300 },
  { tMs: 900, volts: 13.9, amps: 20 },
];
const WEAK_TRACE = TRACE.map((p) => (p.tMs >= 60 && p.tMs < 900 ? { ...p, volts: p.volts - 1.4 } : p));

async function seedRest(t0: number, hours: number, offsetV: number): Promise<number> {
  const { fakeRawState } = require('../test-utils/fakeTransport');
  const rows: any[] = [];
  for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 18, tempC: 30, soc: null });
  const rest0 = t0 + 20 * 60 + 10;
  const v = (s: number) => 12.62 + offsetV + 0.04 * Math.exp(-s / 900) - 0.002 * (s / 3600);
  for (let s = 0; s <= hours * 3600; s += s < 70 * 60 ? 10 : 60) rows.push({ epochS: rest0 + s, volts: +v(s).toFixed(3), amps: -0.05, tempC: 28, soc: null });
  await DB().insertSamples(id(), rows);
  const mean = (a: number, b: number) => { let n = 0; let sum = 0; for (let s = a * 60; s < b * 60; s += 10) { sum += v(s); n++; } return sum / n; };
  const [v0, v1, v2] = [mean(5, 25), mean(25, 45), mean(45, 65)];
  const ext = (v0 * v2 - v1 * v1) / (v0 - 2 * v1 + v2);
  await DB().recordEstimatorState(id(), fakeRawState({
    lastOcvEpoch: rest0 + 3900, lastOcvVolts: ext, lastOcvTempC: 28, lastOcvRestedS: 3900, ocvMethod: 1 as any, ocvV0: v0, ocvV1: v1, ocvV2: v2, ocvExtrapolated: ext, reboots: 7,
  }), rest0 + 3900 + 120);
  return rest0;
}

async function seed(): Promise<void> {
  const { FIX, FIXTURE_CRANKS, resetFixture, seedDatabase } = F();
  resetFixture();
  await seedDatabase(DB());
  const { CFlag } = C();
  const at = (seq: number, daysAgo: number, over: object = {}) => ({ ...FIXTURE_CRANKS[1], seq, epochS: FIXED_S - daysAgo * D, tempC: 20 + (seq % 7), bucketMs: null, prePoints: null, ...over });
  await DB().insertCranks(id(), { id: FIX.batteryId, startEpoch: null }, [
    ...[80, 81, 82, 83].map((seq, i) => at(seq, 12 - i)),
    at(90, 6, { vMin: 7.67, iAtVmin: -871, iPeak: -942, vRest: 12.43, tVminMs: 12, tCatchMs: 850 }),       // a normal start with a trace
    at(91, 5.5, { vMin: 7.67, iAtVmin: -871, iPeak: -942, vRest: 12.43, tVminMs: 12, tCatchMs: 850 }),     // a weak one
    at(92, 5, { flags: CFlag.NO_START, tCatchMs: null }),
    at(94, 4.2, { flags: 0xd44e }),                                                                       // partly recorded
    at(95, 4.1, { iPeak: 560, iAtVmin: 540 }),                                                            // not a start
    at(93, 4.5, { vMin: 7.67, iAtVmin: null, iPeak: -942, vRest: 12.43, tVminMs: null, tCatchMs: null, vMax: null, iMax: null, tIpeakMs: null, tRecoverMs: null }), // v1
  ] as any);
  await DB().saveWaveform(id(), 90, TRACE as any);
  await DB().saveWaveform(id(), 91, WEAK_TRACE as any);
  await DB().saveWaveform(id(), 93, TRACE as any);
  restIds = [await seedRest(FIXED_S - 17 * D, 5, 0.03), await seedRest(FIXED_S - 15 * D, 5, 0.015), await seedRest(FIXED_S - 13 * D, 5, 0)];
  const rows: any[] = [];
  const drive = (from: number, mins: number) => {
    for (let s = 0; s <= mins * 60; s += 10) rows.push({ epochS: from + s, volts: 14.1, amps: s >= 300 && s < 360 ? -5 : 18, tempC: 25 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
    for (let s = 60; s <= 3600; s += 60) rows.push({ epochS: from + mins * 60 + s, volts: 12.62, amps: -0.2, tempC: 25 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
  };
  drive(ROUTE_T, 20); drive(PLAIN_T, 20); drive(NEXT_T, 15);
  await DB().insertSamples(id(), rows);
  for (let i = 0; i < 60; i++) await DB().recordLocation(id(), { epochS: ROUTE_T + 20 * i, lat: 10 + i * 0.0004, lng: 20 + i * 0.0002 });
}

/* ------------------------------------------------------------------ the scenes */

const store = () => F().fixtureStore;
const base = () => (store().getState().fleet as any[])[0];
const withCar = (over: object) => store().setState({ fleet: [{ ...base(), ...over }] });
const offline = () => store().setState({ connection: { phase: 'idle' }, activeDeviceId: null, telemetry: null, liveSoc: null, transport: null });

/** Ten rested starts of a battery at linear health h, graded by the real computeSoh. */
const cranksAt = (h: number, newestS: number, over: object = {}) => {
  const r25 = SE().expectedNewResistance(F().FIX.ratedCca, 0) * (2 - h);
  return Array.from({ length: 10 }, (_, i) => {
    const T = [21, 30, 45, 60, 25][i % 5];
    const r = r25 * SE().cdrTempFactor(T);
    return {
      seq: 900 - i, uptimeMs: 0, epochS: newestS - i * D, vRest: 12.65, vMin: 12.65 - 600 * r, iPeak: -600, iAtVmin: -600, durationMs: 900, rInt: r, ccaEst: 0,
      tempC: T, sampleCount: 4000, flags: 4, bucketMs: 0.256, prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      restClass: 'rested', captureRev: 3, ...over,
    } as any;
  });
};
const sohAt = (h: number, over: object = {}) => SE().computeSoh({ cranks: cranksAt(h, FIXED_S - 3600), ratedCca: F().FIX.ratedCca, chemistry: 0, ...over } as any);
const sample = (ago: number, over: object = {}) => ({ epoch_s: FIXED_S - ago, volts: 12.62, amps: -0.03, temp_c: 18, soc: null, ...over });
const provisional = () => {
  const input = { cranks: cranksAt(0.8, FIXED_S - 3600, { vRest: 12.3 }), ratedCca: F().FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: id(), now: FIXED_S } as any;
  const soh = SE().computeSoh(input);
  return { soh, sohProvisional: SE().provisionalSoh(input, soh) };
};
const alertRow = (aid: string, kind: string, severity: string, title: string, over: object = {}) => ({
  id: aid, vehicle_id: F().FIX.vehicleId, device_id: id(), kind, severity, title: `${F().FIX.vehicleName}: ${title}`, body: `Body of ${kind}.`,
  created_at: FIXED_S - 3600, acknowledged_at: null, snoozed_until: null, notified_at: null, resolved_at: null, ...over,
});
const ALERTS = () => [
  alertRow('w1', 'soh_watch', 'warn', 'battery is weakening'), alertRow('w2', 'no_start', 'critical', 'failed to start'),
  alertRow('w3', 'agm_undercharge', 'info', 'AGM battery not reaching full charge'), alertRow('w4', 'device_silent', 'warn', 'monitor not heard from', { vehicle_id: null }),
];
const listAlerts = (rows: () => any[]) => { jest.spyOn(DB(), 'listAlerts').mockImplementation(async () => rows()); };

const VEHICLE = '../src/app/vehicle/[id]';
const FLEET = '../src/app/(tabs)/index';
const CRANK = '../src/app/crank/[id]';
const TRIP = '../src/app/trip/[id]';
const COMMISSION = '../src/app/commission';
const BOARD = F().FIX.deviceId;
const v = { id: F().FIX.vehicleId };
const crank = (seq: number) => ({ id: `${BOARD}:${seq}` });

const SCENES: Scene[] = [
  { name: 'tabs', route: '../src/app/(tabs)/_layout' },
  { name: 'crash screen', route: '../src/app/_layout', el: (m) => require('react').createElement(m.ErrorBoundary, { error: new Error('the raw message'), retry: () => {} }) },
  { name: 'login', route: '../src/ui/LoginScreen' },
  { name: 'login: sign up', route: '../src/ui/LoginScreen', go: async (t) => { await pressLabel(t, 'Create an account'); } },
  { name: 'fleet: live, no health yet', route: FLEET },
  { name: 'fleet: offline, good', route: FLEET, setup: () => { offline(); withCar({ soh: sohAt(0.95), lastSample: sample(600) }); store().setState({ alerts: ALERTS() }); } },
  { name: 'fleet: provisional', route: FLEET, setup: () => { offline(); withCar({ ...provisional(), lastSample: sample(600) }); } },
  { name: 'fleet: no vehicles', route: FLEET, setup: () => store().setState({ fleet: [] }) },
  { name: 'fleet: could not start', route: FLEET, setup: () => store().setState({ fleet: [], startupError: 'disk full', startupPhase: 'open' }) },
  { name: 'fleet: monitor moved', route: FLEET, setup: () => { offline(); withCar({ device: null, socState: null, movedBoard: { deviceId: id(), movedToName: 'Other car', lastCrankS: FIXED_S - 20 * D, zeroed: null } }); } },
  { name: 'vehicle: live, no health yet', route: VEHICLE, params: v },
  { name: 'vehicle: offline, good', route: VEHICLE, params: v, setup: () => { offline(); withCar({ soh: sohAt(0.95), lastSample: sample(600) }); } },
  { name: 'vehicle: offline, wearing', route: VEHICLE, params: v, setup: () => { offline(); withCar({ soh: sohAt(0.62), lastSample: sample(600) }); } },
  { name: 'vehicle: provisional', route: VEHICLE, params: v, setup: () => { offline(); withCar({ ...provisional(), lastSample: sample(600) }); } },
  { name: 'vehicle: reconnecting', route: VEHICLE, params: v, setup: () => { offline(); store().setState({ reconnecting: true, reconnectAttempts: 2 }); } },
  { name: 'vehicle: no monitor', route: VEHICLE, params: v, setup: () => { offline(); withCar({ device: null, socState: null }); } },
  { name: 'vehicle: monitor moved', route: VEHICLE, params: v, setup: () => { offline(); withCar({ device: null, socState: null, movedBoard: { deviceId: id(), movedToName: 'Other car', lastCrankS: FIXED_S - 20 * D, zeroed: null } }); } },
  { name: 'vehicle: not found', route: VEHICLE, params: { id: 'nobody' } },
  { name: 'engine start: normal', route: CRANK, params: crank(90) },
  { name: 'engine start: weak', route: CRANK, params: crank(91) },
  { name: 'engine start: no start', route: CRANK, params: crank(92) },
  { name: 'engine start: old firmware', route: CRANK, params: crank(93) },
  { name: 'engine start: partly recorded', route: CRANK, params: crank(94) },
  { name: 'engine start: not a start', route: CRANK, params: crank(95) },
  { name: 'engine start: no graph', route: CRANK, params: crank(2) },
  { name: 'engine start: not found', route: CRANK, params: crank(99999) },
  { name: 'engine starts', route: '../src/app/history/[id]', params: v },
  { name: 'drives', route: '../src/app/(tabs)/trips' },
  { name: 'drives: none', route: '../src/app/(tabs)/trips', setup: () => store().setState({ fleet: [] }) },
  { name: 'drive: with a route', route: TRIP, params: { id: encodeURIComponent(`${BOARD}:${ROUTE_T}`) } },
  { name: 'drive: no route', route: TRIP, params: { id: encodeURIComponent(`${BOARD}:${PLAIN_T}`) } },
  { name: 'alerts', route: '../src/app/(tabs)/alerts', setup: () => listAlerts(ALERTS) },
  { name: 'alerts: dismissed', route: '../src/app/(tabs)/alerts', setup: () => listAlerts(() => ALERTS().map((a) => ({ ...a, acknowledged_at: FIXED_S - 60 }))),
    go: async (t) => { await pressLabel(t, /^Show (acknowledged too|alerts you've dismissed)$/); } },
  { name: 'alerts: none, checked', route: '../src/app/(tabs)/alerts', setup: () => { listAlerts(() => []); store().setState({ alertsCheckedAt: (FIXED_S - 300) * 1000 }); } },
  { name: 'alerts: none, not checked', route: '../src/app/(tabs)/alerts', setup: () => listAlerts(() => []) },
  { name: 'settings: signed in', route: '../src/app/(tabs)/settings' },
  { name: 'settings: anonymous', route: '../src/app/(tabs)/settings', setup: () => { mockAccount.current = { kind: 'anonymous', userId: 'u' }; } },
  { name: 'settings: no cloud', route: '../src/app/(tabs)/settings', setup: () => { mockCloud.configured = false; mockAccount.current = { kind: 'unconfigured' }; } },
  { name: 'account: signed in', route: '../src/app/account' },
  { name: 'account: anonymous', route: '../src/app/account', setup: () => { mockAccount.current = { kind: 'anonymous', userId: 'u' }; } },
  { name: 'export', route: '../src/app/export' },
  { name: 'how BatteryBuddy measures', route: '../src/app/how', isNew: true },
  { name: 'add a monitor: none found', route: '../src/app/connect', go: async () => { await act(async () => { jest.advanceTimersByTime(12_100); }); } },
  { name: 'add a monitor: two found', route: '../src/app/connect', setup: () => {
    mockScan = async (add) => {
      add({ id: 'p9', deviceId: null, name: 'BBUD-0001', rssi: -60, kind: 'ble' });
      add({ id: 'p8', deviceId: null, name: 'BBUD-0002', rssi: -90, kind: 'ble' });
    };
  } },
  { name: 'set up: vehicle', route: COMMISSION, params: { deviceId: BOARD }, setup: () => store().setState({ fleet: [] }) },
  { name: 'set up: battery', route: COMMISSION, params: { deviceId: BOARD, vehicleId: v.id, replace: '1' } },
  { name: 'set up: battery, more', route: COMMISSION, params: { deviceId: BOARD, vehicleId: v.id, replace: '1' },
    go: async (t) => { await pressLabel(t, 'Next'); } },
  { name: 'scan', route: '../src/app/scan' },
  { name: 'diagnostics', route: '../src/app/diagnostics' },
  { name: 'diagnostics: not connected', route: '../src/app/diagnostics', setup: offline },
  { name: 'firmware', route: '../src/app/firmware', params: { deviceId: BOARD } },
  { name: 'wifi', route: '../src/app/wifi', setup: () => {
    const t = F().fixtureTransport({ firmware: '0.35.0' }) as any;
    const FW = require('./fixtures/firmware_vectors.json');
    const { decodeWifiLink } = require('../src/device/codec');
    t.wifiLink = decodeWifiLink(Uint8Array.from((FW.vectors.wifiLinkOk.hex.match(/../g) as string[]).map((x) => parseInt(x, 16))));
    t.info = { ...t.info, flashMb: 16 };
    store().setState({ transport: t });
  } },
  // Reading marks what is on the screen as seen, so it is made unseen again before each width.
  { name: 'problems', route: '../src/app/problems', setup: async () => { await DB().setSyncWatermark('problems:seen', '', 0); } },
  { name: 'developer', route: '../src/app/developer' },
  { name: 'rests', route: '../src/app/rests/[id]', params: v },
  { name: 'rest', route: '../src/app/rest/[id]' },
  // ⚠️ LAST: it writes an estimator row newer than every other (RIN_JUMP and TEMP_STUCK), which every screen would read.
  { name: 'vehicle: resistance jump, sensor stuck', route: VEHICLE, params: v, setup: async () => {
    const { fakeRawState } = require('../test-utils/fakeTransport');
    await DB().recordEstimatorState(id(), fakeRawState({ flags: 0x1b }), FIXED_S - 30);
  } },
];

beforeAll(async () => {
  await seed();
  SCENES.find((s) => s.name === 'rest')!.params = { id: `${BOARD}:${restIds[2]}` };
  const ctx = {
    reset: () => {
      jest.restoreAllMocks();
      jest.spyOn(require('react-native').Alert, 'alert').mockImplementation(() => {});
      F().resetFixture();
      mockCloud.configured = true;
      mockScan = async () => {};
      mockAccount.current = { kind: 'linked', userId: 'u', email: 'a@b.c' };
    },
    setParams: (p: Record<string, string>) => { require('expo-router').__params.current = p; },
    deviceId: id(),
  };
  for (const s of SCENES) {
    if (OUT && s.isNew) continue;
    const got = {} as Inventory[string];
    for (const w of Object.keys(WIDTHS) as (keyof typeof WIDTHS)[]) {
      try {
        // eslint-disable-next-line no-await-in-loop
        got[w] = await readScene(s, WIDTHS[w], ctx);
      } catch (e: any) { throw new Error(`${s.name} at ${w}: ${e?.stack ?? e}`); }
    }
    now[s.name] = got;
  }
}, 600_000);

afterAll(() => { jest.useRealTimers(); });

/* ------------------------------------------------------------------ what may have gone, and why */

interface Gone {
  /** The string 3f57e5b printed. */
  was: string | RegExp;
  /** The §A.9 row, or the spec section / decision that removed it. */
  why: string;
  /** What the same scene prints instead. Checked in every scene it went from, at both widths. */
  now: string | RegExp | null;
}

/**
 * ⚠️ EVERY STRING THE APP STOPPED PRINTING SINCE 3f57e5b, AND WHAT TOOK ITS PLACE. A string that vanishes and is not here
 * fails the test: that is the point (the E30 / E37 method). Add a line only with the row or decision that removed it.
 * `now: null` is a string with nothing in its place: those are the only things the app dropped.
 */
const GONE: readonly Gone[] = [
  // --- the §A.9 rows ---
  { was: '[title] Trips', why: 'row 1', now: '[title] Drives' },
  { was: '[tab] Trips', why: 'row 1', now: '[tab] Drives' },
  { was: /^(\d+) recorded starts$/, why: 'row 3 (the vehicle\'s name leads the list header)', now: / · \d+ recorded starts$/ },
  { was: 'State of charge: not enough history yet', why: 'rows 5, 25', now: 'Not enough readings for a chart yet. It needs two or more.' },
  { was: 'State of health: not enough history yet', why: 'rows 6, 25', now: /^(No health history yet\.|Only an early estimate so far, not firm enough to plot\.)/ },
  { was: 'no starts recorded', why: 'row 8', now: 'No engine starts recorded yet' },
  { was: 'provisional', why: 'rows 11, 12b (the fleet card; Details keeps it inside its line)', now: 'early estimate' },
  { was: 'no reading yet', why: 'row 12a', now: 'No reading yet' },
  { was: 'monitor moved', why: 'row 12a', now: 'Monitor moved to another vehicle' },
  { was: 'needs crank data', why: 'row 13', now: 'Needs a few engine starts' },
  { was: 'Healthy', why: 'row 16 (the words follow the interval: this car\'s reaches the watch line)', now: 'May be wearing - keep an eye on it' },
  { was: 'Healthy (early estimate)', why: 'row 16', now: 'Early estimate - too soon to call' },
  { was: 'Streaming from the monitor', why: 'row 18', now: 'Live from the monitor' },
  { was: /^Reconnecting… \(attempt 3\)$/, why: 'row 19 (the attempt count is in "How sure is this?")', now: 'Looking for the monitor: attempt 3' },
  { was: 'Lost the monitor — retrying automatically', why: 'row 19', now: 'It may be out of range, or connected to another phone or iPad.' },
  { was: /^Updated 10m ago · Tap to connect$/, why: 'row 20', now: 'Updated 10 min ago' },
  { was: 'No monitor paired', why: 'row 21', now: 'No monitor yet' },
  { was: 'Tap to pair a BatteryBuddy', why: 'row 21', now: 'Add a monitor' },
  { was: 'Sync now', why: 'row 22', now: 'Download from monitor' },
  { was: 'Details', why: 'row 23', now: 'How sure is this?' },
  { was: 'No crank events recorded yet. Start the engine with the monitor connected and the event will appear here.', why: 'row 26', now: /^No engine starts recorded yet\. A start recorded by the monitor shows here once/ },
  { was: 'Temperature', why: 'row 26b', now: 'Monitor temp' },
  { was: 'Vehicle not found.', why: 'row 27', now: 'This vehicle isn\'t on this device. It may have been archived.' },
  { was: '1 needs attention now', why: 'row 28', now: '1 vehicle needs attention now' },
  { was: 'Tap to review', why: 'row 28', now: 'Review' },
  { was: 'No waveform stored for this event', why: 'row 33', now: 'No start graph saved for this start' },
  { was: 'Terminal voltage', why: 'row 34 (the engine-start graph; the rest curve keeps it)', now: 'Battery voltage' },
  { was: /^A trip appears once the monitor has seen the alternator running/, why: 'row 35', now: /^A drive appears after the engine has run for a couple of minutes/ },
  { was: 'Amp-hours are approximate', why: 'row 37 (E47: under each drive\'s own Details)', now: 'About these numbers' },
  { was: 'Recorded as cranks, but not engine starts', why: 'row 37a', now: 'Recorded by the monitor, but not engine starts' },
  { was: 'Export CSV + graph', why: 'row 38', now: 'Share graph and data' },
  { was: /^The board samples terminal voltage and starter current at the same instant/, why: 'row 38a', now: /^The monitor samples terminal voltage and starter current/ },
  { was: /^3 starts are not plotted: the health figure refuses them \(open one for why\)\.$/, why: 'row 38b (the original opens "About this chart")', now: '3 starts aren\'t on the chart because they couldn\'t be measured cleanly. Open one to see why.' },
  { was: /^Each point is one start the health figure uses, normalised to 25 °C/, why: 'row 38b (now after the not-plotted sentence, in one paragraph)', now: /^3 starts are not plotted: the health figure refuses them \(open one for why\)\. Each point is one start the health figure uses, normalised to 25 °C/ },
  { was: 'Graph', why: 'row 39', now: 'Start graph saved' },
  { was: 'Get graph', why: 'row 39', now: 'Download graph' },
  { was: /^Everything this app records lives on this phone\. Nothing leaves it unless/, why: 'row 40 (it was false)', now: 'Export makes a copy you can share or keep.' },
  { was: 'Your vehicles and crank history are recoverable on any device you sign in from.', why: 'row 41', now: 'Sign in on any phone or iPad to see the same vehicles.' },
  { was: /^No password — there is nothing for this app to store or leak\.$/, why: 'row 44 (above a password field)', now: null },
  { was: /^The monitor never talks to the cloud\. This phone reads it over Bluetooth/, why: 'row 45', now: /^This app reads the monitor over Bluetooth and backs up what it reads/ },
  { was: 'Cranks', why: 'row 46', now: 'Engine starts' },
  { was: 'Graphs', why: 'row 46', now: 'Start graphs' },
  { was: 'Resting reads', why: 'row 46', now: 'Resting readings' },
  { was: 'Log rows', why: 'row 46', now: 'Readings' },
  { was: 'critical', why: 'row 47', now: /^(Needs attention|Dec 2 · Was: Needs attention)$/ },
  { was: 'warn', why: 'row 47', now: /^(Check soon|Dec 2 · Was: Check soon)$/ },
  { was: 'info', why: 'row 47', now: /^(Note|Dec 2 · Was: Note)$/ },
  { was: 'Test Falcon · 12/2/2026', why: 'row 48', now: 'Test Falcon' },
  { was: 'Unknown vehicle · 12/2/2026', why: 'row 48, A.8.7 (the "Other vehicles" group)', now: 'No vehicle' },
  { was: /^Not checked yet since the app opened: alerts are checked after a sync/, why: 'row 49', now: /^Not checked yet since the app opened\. Alerts are checked after the app talks to a monitor/ },
  { was: /on the data this phone held then\./, why: 'row 49a', now: /on the data held on this device then\./ },
  { was: 'Sign in to your batteries', why: 'row 50', now: 'Sign in to see your vehicles' },
  { was: 'Signing in restores the vehicles and crank history saved to your account.', why: 'row 50', now: 'Signing in brings back your vehicles and their history.' },
  { was: /^Your batteries, cranks and history are saved to this account/, why: 'row 50', now: /^Your vehicles and their history are saved to this account/ },
  { was: /^The fastest route is the barcode\./, why: 'row 51', now: /^Scanning is quickest\. Most barcodes only identify the product/ },
  { was: /^Make sure the vehicle's ignition has been on at least once/, why: 'row 53', now: 'Turn the ignition on once so the monitor wakes up, and stay near the car.' },
  { was: 'BBUD-0001 · -60 dBm', why: 'row 54', now: 'Strong signal' },
  { was: 'BBUD-0002 · -90 dBm', why: 'row 54', now: 'Weak signal: move closer' },
  { was: 'Nearby monitors', why: 'row 55 (the header says "Add a monitor")', now: null },
  { was: /^This screen hit an error\. It has been recorded under Settings/, why: 'row 56', now: /^This screen hit an error\. Your data is safe/ },
  { was: 'ready', why: 'row 57', now: 'Connected' },
  { was: 'Board', why: 'row 59 (the pill on Rests)', now: 'From monitor' },
  { was: 'What the monitor can hear', why: 'row 60', now: 'Networks the monitor can see' },
  // --- changed under a spec section rather than a row ---
  { was: 'Pair a BatteryBuddy monitor to start tracking a battery.', why: 'A.8.1 empty state', now: /^BatteryBuddy watches your car battery's charge and health\./ },
  { was: /^Updated 10m ago$/, why: 'A.8.1, B.4 (one relative format)', now: 'Updated 10 min ago' },
  { was: 'Right now', why: 'A.8.2 live block', now: 'Right now · live from the monitor' },
  { was: '625 CCA', why: 'A.8.2 Battery and monitor (the row\'s label says cold cranking amps)', now: '625 A' },
  { was: '9/3/2026', why: 'B.4 (one date format)', now: 'Sep 3, 2026' },
  { was: /^Nov 28, 9:36 AM · Not a start$/, why: 'A.8.2 Last start (the verdict leads)', now: 'Not a start · Nov 28, 9:36 AM' },
  { was: /averaged on this phone from the raw readings/, why: 'E46 data track (raw rows are kept 30 days, not 14)', now: /^Shaded band is the average;.*Hours from the last 30 days are averaged on this phone/ },
  { was: 'Watch', why: 'A.8.2 (P1a review: the amber card is a calm line in the hero; its sentences are in the MoreText)', now: 'Sharp internal-resistance rise' },
  { was: 'Fault', why: 'A.8.2 (the same, for the stuck temperature sensor)', now: 'Temperature sensor stuck' },
  { was: /^(holds 10\.29 V|dips to 9\.55 V — below the 9\.6 V floor|ok|check)$/, why: 'D1 (PR #152): "Cranking voltage" is judged on the starts\' own traces, and this fixture\'s have none', now: 'not judged: no full stored trace of the starts in the last 45 days' },
  { was: /^\w{3}, Nov (18|26|27|28), \d+:\d\d (AM|PM)$/, why: 'B.4 (fmtWhen "full")', now: /^\w{3}, Nov (18|26|27|28) at \d+:\d\d (AM|PM)$/ },
  { was: 'Lowest point', why: 'A.5 stacked graph, A.8.3', now: 'Lowest voltage' },
  { was: 'Starter current', why: 'A.5 (current drawn, positive upward)', now: 'Current drawn' },
  { was: 'mean while cranking', why: 'A.8.3 with D1 (no phase timing: the average runs past the start)', now: 'mean to the end of the trace, not only cranking' },
  { was: 'Internal resistance over time (at 25 °C)', why: 'A.8.4 (ChartFrame title with its unit)', now: 'Internal resistance at 25 °C, mΩ' },
  { was: '1 event that was not a start', why: 'A.2.4 ("crank event" retired)', now: '1 record that was not a start' },
  { was: 'Open', why: 'A.8.7', now: 'Open vehicle' },
  { was: 'Show acknowledged too', why: 'A.8.7', now: 'Show alerts you\'ve dismissed' },
  { was: 'Cloud sync', why: 'A.8.8, A.2.4', now: 'Sync' },
  { was: /^Mirrors your vehicles, batteries, crank history, waveforms/, why: 'A.8.8 (the Sync text follows the account)', now: /^(Your vehicles and history are backed up to your account automatically\.|Backed up, but only this install can read the backup)/ },
  { was: 'Connect ›', why: 'A.8.10', now: 'Connect' },
  { was: 'Nothing found. Check that the monitor has power and is within a few metres.', why: 'A.8.10 (it names the one-device rule)', now: /^No monitors found\. Turn the ignition on once/ },
  { was: 'Skip — enter details myself', why: 'A.8.11', now: 'Enter details myself' },
  { was: 'Add capacity, brand and more', why: 'A.8.11', now: 'More details' },
  { was: /^\d+\.\d years$/, why: 'E46 QA defect 19 (a battery under two years old says its age in days or months, never "0.0 years")', now: /^(\d+ days?|\d+ months|\d+\.\d years)$/ },
  { was: 'Replace the battery or monitor, or archive', why: 'A.8.2 / E49 (Manage this vehicle gains Edit vehicle details)', now: 'Rename, replace the battery or monitor, or archive' },
  // --- the E46 visual QA pass (2026-12-03 report) ---
  { was: 'No crank was recorded for this drive', why: 'A.2.4 ("crank" retired; QA defect 15)', now: 'No start was recorded for this drive' },
  { was: 'no crank recorded', why: 'A.2.4 ("crank" retired; QA defect 15)', now: 'No start recorded' },
  { was: 'Trip routes: record where each drive went', why: 'A.2.4 ("trip" retired; QA defect 23)', now: 'Routes: record where each drive went' },
  // --- the E46 visual QA pass 2 (fix-c) ---
  { was: 'Archiving takes this vehicle out of your fleet list. Its battery record, every crank event, waveform and reading are kept and can be restored — nothing is deleted.',
    why: 'A.2.4 ("crank event" and "waveform" retired; QA pass 2, iphone17-light-manage-2)',
    now: 'Archiving takes this vehicle out of your fleet list. Its battery record, every engine start, start graph and reading are kept and can be restored — nothing is deleted.' },
  { was: 'same instant as Vmin', why: 'A.2.4 / A.9 (no "Vmin" in consumer copy; QA pass 2, ipad13-light-start-luke-2)', now: 'at the same instant as the lowest voltage' },
  // E52 (OPEN_WORK.md, Chris 2026-12-05: "The idle current draw should also be removed since we cannot measure that
  // effectively"): the vehicle's Parked current row and its card's words, and the drive's parked-draw line. Nothing
  // replaces them on purpose - the parked current cannot be measured, so no screen says anything about it.
  { was: /^(Parked current|No parked time recorded yet\.|This monitor does not report parked current\. Firmware 0\.21\.0 or newer is needed\.|Parked draw not measured: .*)$/,
    why: 'E52 (the parked current cannot be measured)', now: null },
  // E52, the same decision, on the live card: parked (the board's engine-off flag) and under REST.currentThresholdA, the
  // Current tile shows no figure and the card says why; a load of 0.5 A or more is still shown with its ±
  // (vehicleView isParkedQuietCurrent). These two scenes are parked at 97 mA.
  { was: /^(-97|mA|discharging)$/, why: 'E52 (the live card shows no parked draw)', now: 'not shown while parked' },
  { was: /^instant reading, 97 mA ± .* out of the battery \(not a verdict\)$/, why: 'E52 (the live card shows no parked draw)',
    now: /^Not shown while parked: the current sensor's zero offset is as large as a parked car's draw, so that draw cannot be measured\./ },
  // E54 (OPEN_WORK.md, Luke's pre-expo review 2026-12-08: "focus more on the plots and derivations"; "Shouldn't this just
  // be CA? Why is the range so large?"): the resistance chart's note opens with how R is measured, and the CCA range
  // names the rating it is compared with.
  { was: "Each point is one start that passes the health checks, normalised to 25 °C. Filled points follow 8 h or more of rest. The line breaks where the monitor's crank capture changed.",
    why: 'E54 (the derivation of R first)', now: /^Each point is one start's internal resistance, R = ΔV ÷ ΔI from simultaneously sampled voltage and current, normalised to 25 °C; only starts that pass the health checks are shown\. Filled points follow 8 h or more of rest\./ },
  { was: /^cranks like \d+–\d+ CCA$/, why: 'E54 (the rating beside the CCA range)', now: /^cranks like \d+–\d+ CCA \(rated \d+ CCA\)/ },
  // E56 (OPEN_WORK.md, Chris 2026-12-09: "Get rid of the wide range part. Get rid of it on the my vehicles screen too"):
  // a charge past the Rough bar has no words under its number on the vehicle screen (My Vehicles never printed them).
  // What stays in their place is the figure's age line under the number (since E59 without the range E40 put there),
  // checked here in every scene they went from.
  { was: /^(Well charged|Partly charged|Low - drive or charge it soon) \(wide range\)$/, why: 'E56 (no wide-range wording)', now: /^estimate, reads high · / },
  // E59 (OPEN_WORK.md, Chris 2026-12-09, of "40–100% · last rest, 2 days ago" on both screens: "I said get rid of these"):
  // a charge past the Rough bar has no range beside its number. The number and its age stay, checked here; the range is
  // one tap away under "How sure is this?" (Withheld, Range N–M%) and in the card's Details, as health's has been since E21.
  { was: /^\d+–\d+% · estimate, reads high · engine-off time unknown \(taken as 65 min\)$/, why: 'E59 (no charge range beside the number)',
    now: 'estimate, reads high · engine-off time unknown (taken as 65 min)' },
  // E59, the same ask: the tier sentence under "How sure is this?" said the figure was shown only with its range, untrue
  // once the range left the number's side. It now says how to read the number, as the health one does.
  { was: 'Shown only with its range: the range is wider than the Rough bar.', why: 'E59 (the range is not beside the number)',
    now: 'Treat it as Rough or worse: the range is wider than the Rough bar.' },
  // E58 (OPEN_WORK.md, Chris 2026-12-09: "remove that text jargon and the extra text that we don't need to see", after
  // Luke's "Why is this here again? I thought we use the offset no matter what"): the "Resting voltage, two ways" panel
  // on the vehicle and rest screens - the board's uncorrected 65-minute reading beside the EMA tracking average and the
  // EMA-slope projection. Nothing replaces it: the resting-voltage card above it (the reading that counts, unchanged)
  // and, on the rest screen, the 65-minute reading's own row and workings (with how far it reads high) stay. The bare
  // "Tracking average" is that average's dashed line on the whole-rest chart: the panel was its only explanation.
  { was: /^(Resting voltage, two ways|Board's 65-minute prediction · Rough|12\.618 V|Tracking average(, 10-min EMA \(a reading, not a forecast\)( · still settling · Estimated)?)?|Projected 12-hour voltage \(EMA slope at 6 h\)|Not shown: (the engine stop was not seen in the log|not yet 6 h since the engine stopped|A smoothed reading of the terminal, not a prediction - it follows the car's own parked draw and the engine bay cooling as well as the battery settling)\.|Same rest as above\. No tracking average: this phone holds no quiet logged readings for this rest\.|The tracking average is as of .*\. Tap a row for how each is worked out\.)$/,
    why: 'E58 (the two-ways panel)', now: null },
  // E58, the same ask: the three superseded rows of "How this is calculated", each withheld with a decision number as
  // its reason. Still computed and tested (methodsSoc.ts, methodsSoh.ts); hidden as the Arrhenius rows are.
  { was: /^(CDR linear 11\.82–12\.80 V \(superseded\)|Health vs 5\.4\/CCA \(superseded reference\)|Health trend \(superseded\)|Not shown: superseded by decision D[13] .*)$/,
    why: 'E58 (superseded methods)', now: null },
  // E58, the same ask: the "To improve" list names no ledger row or decision number; what to do is unchanged.
  { was: /^To improve: .*\(ledger row g\)\. A battery-case temperature probe \(D35\) or a two-temperature tempco measurement on one battery\.$/,
    why: 'E58 (plain remedies)', now: /^To improve: .*Zero the current channel, then record two parks of 36 h or more\. A temperature probe on the battery case, or one battery measured at two temperatures\.$/ },
];

/**
 * §A.9's "Current" words that a test can name, each with its "Proposed" words (any one of them). ⚠️ NO VACUOUS ABSENCE
 * (spec C.0): `not.toContain('Get graph')` passes for ever once the app says "Download graph", so a negative assertion on
 * an old word must sit in a test that also names the new one. Words the app still prints somewhere (E13's labels, the
 * tier names, "Terminal voltage" on the rest curve) are not here: their absence can still fail.
 */
const A9: readonly { row: string; current: RegExp; proposed: RegExp }[] = [
  { row: '2', current: /^Crank event$/, proposed: /Engine start/ },
  { row: '3', current: /^(\$\{.*\}|Test Falcon) history$/, proposed: /Engine starts/ },
  { row: '5', current: /State of charge over time|How full the battery has been, day by day/, proposed: /State of charge, %|How full the battery has been\./ },
  { row: '6', current: /State of health over time|How healthy the battery measured/, proposed: /State of health, %|Measured at engine starts|No health history yet/ },
  { row: '7', current: /monitor's count \(estimate\)|resting reading, (Good or better|Estimated or Rough)/, proposed: /Monitor's running estimate|Resting reading, / },
  { row: '8', current: /no starts recorded/, proposed: /No engine starts recorded yet/ },
  { row: '9', current: /none usable yet/, proposed: /none could be measured yet/ },
  { row: '10', current: /of 3 usable starts/, proposed: /measurable engine starts|Not certain enough/ },
  { row: '13', current: /needs crank data|no health figure yet/, proposed: /Needs a few engine starts|No health reading yet/ },
  { row: '18', current: /Streaming from the monitor/, proposed: /Live from/ },
  { row: '19', current: /Lost the monitor|Reconnecting…/, proposed: /Looking for the monitor|It may be out of range/ },
  { row: '20', current: /Tap to connect/, proposed: /Connect|Not connected/ },
  { row: '21', current: /No monitor paired|Tap to pair/, proposed: /No monitor yet|Add a monitor/ },
  { row: '25', current: /not enough history yet/, proposed: /Not enough readings for a chart yet|No health history yet|Only an early estimate/ },
  { row: '26', current: /No crank events recorded yet/, proposed: /No engine starts recorded yet/ },
  { row: '27', current: /Vehicle not found/, proposed: /isn't on this device|isn\\'t on this device/ },
  { row: '28', current: /things? to watch|needs? attention now|Tap to review/, proposed: /vehicles? (to check soon|needs? attention now)|Review/ },
  { row: '29-30', current: /Tap the chart to see|Touch and drag/, proposed: /Touch the chart to read a point|CHART_TOUCH_PROMPT|Tap the chart to see a (point|start) and which battery/ },
  { row: '31', current: /Not enough history yet/, proposed: /Not enough readings to draw yet/ },
  // The chart's line label only: the Health evidence factor still says "below the 9.6 V floor" (domain text).
  { row: '32', current: /^[\d.]* ?V floor$/, proposed: /V minimum/ },
  { row: '33', current: /No waveform stored/, proposed: /No start graph saved/ },
  { row: '35', current: /A trip appears once/, proposed: /A drive appears after/ },
  { row: '37', current: /Amp-hours are approximate/, proposed: /About these numbers|trips-drive-caveat|trip-caveat|trips-caveat/ },
  { row: '37a', current: /implausible readings excluded|Recorded as cranks/, proposed: /odd readings? left out|Recorded by the monitor/ },
  { row: '38', current: /Export CSV/, proposed: /Share graph and data/ },
  { row: '38a', current: /The board samples/, proposed: /The monitor samples/ },
  { row: '38b', current: /not plotted/, proposed: /on the chart because/ },
  { row: '39', current: /Get graph/, proposed: /Download graph/ },
  { row: '40', current: /lives on this phone\. Nothing leaves it/, proposed: /Export makes a copy/ },
  { row: '41', current: /recoverable on any device/, proposed: /Sign in on any phone or iPad/ },
  { row: '44', current: /nothing for this app to store or leak|No password/, proposed: /This option signs you in|emailed link|Choose a password/ },
  { row: '45', current: /monitor never talks to the cloud/, proposed: /reads the monitor over Bluetooth and backs up/ },
  { row: '46', current: /Resting reads|Log rows/, proposed: /Resting readings|'Readings'|Start graphs/ },
  { row: '49', current: /clean bill of health/, proposed: /doesn't mean every battery is fine|doesn\\'t mean every battery is fine/ },
  { row: '49a', current: /data this phone held/, proposed: /data held on this device/ },
  { row: '50', current: /Sign in to your batteries|crank history/, proposed: /Sign in to see your vehicles|vehicles and (their )?history/ },
  { row: '51', current: /fastest route is the barcode/, proposed: /Scanning is quickest/ },
  { row: '52', current: /This is not cosmetic/, proposed: /Pick the type printed on the battery/ },
  { row: '53', current: /awake and advertising|ignition has been on at least once/, proposed: /Turn the ignition on once/ },
  { row: '54a', current: /Can't search for hardware/, proposed: /Can't search for monitors/ },
  { row: '55', current: /Nearby monitors/, proposed: /Find the monitor/ },
  { row: '58', current: /^Reboot device$/, proposed: /Restart the monitor/ },
  { row: '60', current: /What the monitor can hear/i, proposed: /Networks the monitor can see/ },
];

/** Chart text (SVG) that went: axis labels and the old single-panel start graph. The plotted values are pinned elsewhere. */
const CHART_GONE: readonly Gone[] = [
  { was: /^\d{1,2}\/\d{1,2}$/, why: 'A.5 x axis ("Nov 3", never "11/3")', now: /^Nov \d{1,2}$/ },
  { was: /^(-?\d+(\.\d+)?|0 ms|0A|A|ms)$/, why: 'A.5 (the start graph\'s two panels, and tick values at the new tick count)', now: /^-?\d+(\.\d+)?/ },
  { was: 'V floor', why: 'row 32', now: / V minimum$|^V minimum$/ },
];

/**
 * What 1032 x 1376 prints and 390 x 844 does not, by the spec. Nothing may go the other way: the phone is never shown
 * something the iPad drops (A.3.1, layout never drops content).
 */
const IPAD_ONLY: Readonly<Record<string, readonly string[]>> = {
  // A.8.1: the wide card draws the dials, with the dial words under them; the grid card's pill and status say it.
  'fleet: offline, good': ['May be wearing - keep an eye on it'],
  'fleet: provisional': ['Early estimate - too soon to call'],
  // A.3.3: the 60-second voltage trace is drawn from medium up.
  'vehicle: live, no health yet': ['last 0 s of voltage · 12.61 V'],
  'vehicle: resistance jump, sensor stuck': ['last 0 s of voltage · 12.61 V'],
};

const hits = (p: string | RegExp, s: string) => (typeof p === 'string' ? p === s : p.test(s));
const both = (x: Record<keyof typeof WIDTHS, SceneStrings>, k: keyof SceneStrings) => [...new Set([...x.phone[k], ...x.ipad[k]])];

/** The committed "before": one table of strings, and each scene's as indexes into it (both widths together). */
interface Before { from: string; strings: string[]; scenes: Record<string, { text: number[]; chart: number[] }> }

if (OUT) {
  test('writes what this tree prints (run on 3f57e5b to make the committed before)', () => {
    const strings = [...new Set(Object.values(now).flatMap((x) => [...both(x, 'text'), ...both(x, 'chart')]))].sort();
    const at = new Map(strings.map((x, i) => [x, i]));
    const ix = (xs: string[]) => xs.map((x) => at.get(x)!).sort((a, b) => a - b);
    const out: Before = {
      from: '3f57e5b', strings,
      scenes: Object.fromEntries(Object.entries(now).map(([n, x]) => [n, { text: ix(both(x, 'text')), chart: ix(both(x, 'chart')) }])),
    };
    // One string and one scene per line, so a diff of this file reads.
    fs.writeFileSync(OUT, `{\n"from": "3f57e5b",\n"strings": [\n${strings.map((x) => JSON.stringify(x)).join(',\n')}\n],\n"scenes": {\n${
      Object.entries(out.scenes).map(([n, x]) => `${JSON.stringify(n)}: ${JSON.stringify(x)}`).join(',\n')}\n}\n}\n`);
  });
} else {
  const before = JSON.parse(fs.readFileSync(BEFORE, 'utf8')) as Before;
  const was = (n: string, k: keyof SceneStrings) => before.scenes[n][k].map((i) => before.strings[i]);

  test('the same scenes on both sides, each with something on it', () => {
    expect(before.from).toBe('3f57e5b');
    expect(Object.keys(before.scenes).sort()).toEqual(SCENES.filter((s) => !s.isNew).map((s) => s.name).sort());
    expect(SCENES.length).toBeGreaterThan(50);
    for (const s of SCENES) expect([s.name, now[s.name].phone.text.length > 0, now[s.name].ipad.text.length > 0]).toEqual([s.name, true, true]);
    // The fixture really reaches the deep screens: closed disclosures would leave a few dozen strings here.
    for (const n of ['vehicle: live, no health yet', 'diagnostics']) expect(now[n].phone.text.length).toBeGreaterThan(120);
  });

  test.each([['text', GONE], ['chart', CHART_GONE]] as const)('every %s string that vanished is listed with its row, and its replacement is on the same screen', (kind, gone) => {
    const unlisted: string[] = [];
    const missing: string[] = [];
    const used = new Set<Gone>();
    for (const n of Object.keys(before.scenes)) {
      const have = { phone: now[n].phone[kind], ipad: now[n].ipad[kind] };
      const all = new Set([...have.phone, ...have.ipad]);
      for (const s of was(n, kind)) {
        if (all.has(s)) continue;
        const g = gone.find((x) => hits(x.was, s));
        if (!g) { unlisted.push(`${n}: ${s}`); continue; }
        used.add(g);
        if (g.now == null) continue;
        for (const w of ['phone', 'ipad'] as const) {
          if (!have[w].some((x) => hits(g.now!, x))) missing.push(`${n} at ${w}: "${s}" (${g.why}) without ${g.now}`);
        }
      }
    }
    expect(unlisted).toEqual([]);
    expect(missing).toEqual([]);
    // The list only holds what is true: an entry nothing needs any more is removed.
    expect(gone.filter((g) => !used.has(g)).map((g) => `${g.was} (${g.why})`)).toEqual([]);
  });

  test('only these strings have nothing in their place', () => {
    expect(GONE.filter((g) => g.now == null).map((g) => g.why)).toEqual([
      'row 44 (above a password field)', 'row 55 (the header says "Add a monitor")',
      'E52 (the parked current cannot be measured)',
      'E58 (the two-ways panel)', 'E58 (superseded methods)',
    ]);
  });

  test('390 and 1032 print the same strings (layout never drops content)', () => {
    const diff: Record<string, { phoneOnly: string[]; ipadOnly: string[] }> = {};
    for (const s of SCENES) {
      const p = new Set(now[s.name].phone.text);
      const i = new Set(now[s.name].ipad.text);
      const phoneOnly = [...p].filter((x) => !i.has(x));
      const ipadOnly = [...i].filter((x) => !p.has(x));
      if (phoneOnly.length || ipadOnly.length) diff[s.name] = { phoneOnly, ipadOnly };
    }
    expect(diff).toEqual(Object.fromEntries(Object.entries(IPAD_ONLY).map(([n, xs]) => [n, { phoneOnly: [], ipadOnly: [...xs] }])));
  });

  test('no vacuous absence: a negative assertion on a §A.9 "Current" string sits with its "Proposed" string in the same test', () => {
    const ts = require('typescript') as typeof import('typescript');
    const NEG = new Set(['toMatch', 'toContain', 'toEqual', 'toBe']);
    const bad: string[] = [];
    let seen = 0;
    for (const file of fs.readdirSync(__dirname).filter((x) => /\.test\.tsx?$/.test(x) && x !== path.basename(__filename))) {
      const src = ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, file), 'utf8'), ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      /** The nearest it(...) / test(...) (also .each) around a node, else the whole file. */
      const testOf = (n: import('typescript').Node): string => {
        for (let p = n.parent; p; p = p.parent) {
          if (ts.isCallExpression(p) && /^(it|test)\b/.test(p.expression.getText(src))) return p.getText(src);
        }
        return src.getText();
      };
      const walk = (n: import('typescript').Node): void => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && NEG.has(n.expression.name.text)
          && ts.isPropertyAccessExpression(n.expression.expression) && n.expression.expression.name.text === 'not' && n.arguments.length) {
          const lits: string[] = [];
          const collect = (a: import('typescript').Node): void => {
            if (ts.isStringLiteralLike(a)) lits.push(a.text);
            else if (ts.isRegularExpressionLiteral(a)) lits.push(a.text.slice(1, a.text.lastIndexOf('/')).replace(/\\([().?*+])/g, '$1'));
            else if (ts.isTemplateExpression(a)) lits.push(a.getText(src));
            ts.forEachChild(a, collect);
          };
          n.arguments.forEach(collect);
          for (const l of lits) {
            for (const row of A9) {
              if (!row.current.test(l)) continue;
              seen += 1;
              if (!row.proposed.test(testOf(n))) bad.push(`${file}:${src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1} row ${row.row}: ${l.slice(0, 80)}`);
            }
          }
        }
        ts.forEachChild(n, walk);
      };
      walk(src);
    }
    // The scan finds the ones it should (vehicleMerge's "Get graph", screens.smoke's "Nearby monitors", ...).
    expect(seen).toBeGreaterThan(8);
    expect(bad).toEqual([]);
  });

  test('no screen promises a drag: charts are read by touch', () => {
    // The finish line of rows 29-30 (P3 acceptance 7): on iOS 26 a rightward drag pops the screen.
    for (const s of SCENES) for (const x of both(now[s.name], 'text')) expect([s.name, x]).not.toEqual([s.name, expect.stringMatching(/\bdrag\b|swipe/i)]);
    expect(both(now['vehicle: live, no health yet'], 'text').length).toBeGreaterThan(0);
    expect(both(now.rests, 'text')).toContain('Touch the chart to read a point.');
  });
}
