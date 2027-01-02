/**
 * E46 P5 (spec A.8.10, A.8.11, A.8.12, A.9 rows 51-54a, C.7): Add a monitor, Set up battery and Scan, rendered.
 *
 * Add a monitor runs here WITH a Bluetooth radio (expo-device says it is a device and the BLE scanner is a stand-in
 * that reports what each test asks), so the found-monitor cards, the connect failure and the 12-s "nothing found"
 * text are the real screen's. The no-radio path (the Expo Go text, only in __DEV__) is in e46P5.windows.test.tsx,
 * which renders as the simulator does.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import * as fs from 'fs';
import * as path from 'path';

jest.setTimeout(120_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null,
  isCloudConfigured: () => false,
  signOutCloud: async () => {},
  ensureSession: async () => null,
}));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
const mockNav = { setOptions: jest.fn() };
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), dismissTo: jest.fn() };
  return {
    __params: params,
    __router: router,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => mockNav,
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
// A phone with a radio: BLE_AVAILABLE is true, and the scanner below stands in for react-native-ble-plx.
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { appOwnership: null } }));
let mockScan: (add: (d: any) => void) => Promise<void> = async () => {};
jest.mock('../src/device/bleTransport', () => ({
  BleScanner: class { start(add: (d: any) => void) { return mockScan(add); } stop() {} },
}));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({}));
jest.mock('react-native-maps', () => ({}));
let mockCameraProps: any = null;
jest.mock('expo-camera', () => {
  const cam = { granted: true, canAskAgain: true, status: 'granted' };
  return {
    CameraView: (p: any) => { mockCameraProps = p; return null; },
    useCameraPermissions: () => [cam, jest.fn(), jest.fn(async () => cam)],
  };
});
jest.mock('expo-haptics', () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: 0 } }));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import { Alert } from 'react-native';
import * as DB from '../src/db';
import { signalWords } from '../src/ui/setup/MonitorCard';
import { resetDevMode, tapForDevMode } from '../src/state/devMode';
import { resetPushGuard } from '../src/ui/nav';
import { lightTheme } from '../src/ui/theme';
import { FIX, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };
const router = () => require('expo-router').__router as Record<'push' | 'replace' | 'back', jest.Mock>;

function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children ?? null);
}
const flat = (s: unknown) => (StyleSheet.flatten(s as any) ?? {}) as Record<string, any>;

async function settle() {
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
const mounted = new Set<ReactTestRenderer>();
async function unmountAll() {
  for (const r of [...mounted]) {
    mounted.delete(r);
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { r.unmount(); });
  }
}
async function render(el: React.ReactElement) {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  mounted.add(tree!);
  await settle();
  return { tree: tree!, text: () => textOf(tree!.toJSON()).replace(/\s+/g, ' ') };
}
const byId = (tree: ReactTestRenderer, id: string) =>
  tree.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string');
/** The pressable (composite) node with this testID. */
const pressableById = (tree: ReactTestRenderer, id: string) => {
  const hit = tree.root.findAll((n) => n.props?.testID === id && typeof n.props?.onPress === 'function')[0];
  if (!hit) throw new Error(`no pressable ${id}`);
  return hit;
};
async function tap(tree: ReactTestRenderer, id: string) {
  const p = pressableById(tree, id);
  await act(async () => { await p.props.onPress(); });
  await settle();
}
/** A Button by its label, or a chip by its accessibilityLabel (as screensDiag.smoke's control()). */
function control(tree: ReactTestRenderer, label: string) {
  const hits = tree.root.findAll((n) => (n.props?.label === label || n.props?.accessibilityLabel === label)
    && typeof n.props?.onPress === 'function');
  if (!hits.length) throw new Error(`no control labelled ${label}`);
  return hits[0];
}
async function press(tree: ReactTestRenderer, label: string) {
  const c = control(tree, label);
  await act(async () => { await c.props.onPress(); });
  await settle();
}
const field = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll((n) => n.props?.accessibilityLabel === label && typeof n.props?.onChangeText === 'function')[0];
async function type(tree: ReactTestRenderer, label: string, v: string) {
  await act(async () => { field(tree, label).props.onChangeText(v); });
  await settle();
}
const lastOptions = () => {
  const calls = mockNav.setOptions.mock.calls;
  return calls[calls.length - 1]?.[0] as Record<string, any>;
};

let alertSpy: jest.SpyInstance;
beforeAll(async () => {
  require('../src/app/connect'); require('../src/app/commission'); require('../src/app/scan');
  resetFixture();
  await seedDatabase(DB);
}, 120_000);
beforeEach(() => {
  resetFixture(); setParams({}); resetDevMode(); resetPushGuard();
  mockNav.setOptions.mockClear();
  for (const f of Object.values(router())) f.mockClear();
  mockScan = async () => {};
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await unmountAll();
  alertSpy.mockRestore();
  jest.useRealTimers();
});

/* =============================================================== Add a monitor (A.8.10) */

describe('signal words (A.9 row 54)', () => {
  test('-55 strong, -70 good, -80 weak; the edges are -60 and -75', () => {
    expect(signalWords(-55)).toBe('Strong signal');
    expect(signalWords(-70)).toBe('Good signal');
    expect(signalWords(-80)).toBe('Weak signal: move closer');
    expect(signalWords(-60)).toBe('Strong signal');
    expect(signalWords(-61)).toBe('Good signal');
    expect(signalWords(-75)).toBe('Good signal');
    expect(signalWords(-76)).toBe('Weak signal: move closer');
    expect(signalWords(null)).toBeNull();
    expect(signalWords(Number.NaN)).toBeNull();
    // A real BLE RSSI is negative: CoreBluetooth's 127 is "not available", and 0 is "unknown" (domain/wifiUplink.ts).
    // Neither may read as the best word.
    expect(signalWords(127)).toBeNull();
    expect(signalWords(0)).toBeNull();
    expect(signalWords(-1)).toBe('Strong signal');
  });
});

describe('Add a monitor', () => {
  const Connect = () => require('../src/app/connect').default;
  const three = [
    { id: 'p1', deviceId: '96AE', name: 'BBUD-96AE', rssi: -55, kind: 'ble' },
    { id: 'p2', deviceId: '733A', name: 'BBUD-733A', rssi: -70, kind: 'ble' },
    { id: 'p3', deviceId: 'CFAE', name: 'BBUD-CFAE', rssi: -80, kind: 'ble' },
  ];

  test('found monitors read in signal words; no "dBm" and no ID outside Developer Mode', async () => {
    // p4 has a real 12-hex board ID, so "no ID" can fail: with the gate broken, its expert line would read "ID 441d645096ae".
    mockScan = async (add) => { three.forEach(add); add({ id: 'p4', deviceId: '441d645096ae', name: 'BBUD-9AE0', rssi: -67, kind: 'ble' }); };
    const { tree, text } = await render(React.createElement(Connect()));
    expect(text()).toContain('BBUD-96AE');
    expect(textOf(byId(tree, 'connect-monitor-p1-signal')[0])).toBe('Strong signal');
    expect(textOf(byId(tree, 'connect-monitor-p2-signal')[0])).toBe('Good signal');
    expect(textOf(byId(tree, 'connect-monitor-p3-signal')[0])).toBe('Weak signal: move closer');
    expect(text()).not.toMatch(/dBm/);
    expect(text()).toContain('BBUD-9AE0');
    expect(text()).not.toMatch(/\bID\b/);
    expect(text()).not.toContain('441d645096ae');
    expect(byId(tree, 'connect-monitor-p1-expert')).toHaveLength(0);
    expect(byId(tree, 'connect-monitor-p4-expert')).toHaveLength(0);
    // [Connect] is one control per card, named for VoiceOver.
    expect(byId(tree, 'connect-monitor-p2')[0].props.accessibilityLabel).toBe('Connect to BBUD-733A. Good signal');
  });

  test('with a radio, at the five QA widths (spec D.1 items 1-2): every testID at 390 at every width; signal words, no dBm, no ID', async () => {
    const { QA_WIDTHS, setWindow } = require('../test-utils/window') as typeof import('../test-utils/window');
    const H: Record<number, number> = { 390: 844, 744: 1133, 834: 1194, 1032: 1376, 1376: 1032 };
    const scan = [...three, { id: 'p4', deviceId: '441d645096ae', name: 'BBUD-9AE0', rssi: -67, kind: 'ble' }];
    let at390: Set<string> | null = null;
    try {
      for (const w of QA_WIDTHS) {
        setWindow(w, H[w]);
        mockScan = async (add) => { scan.forEach(add); };
        const { tree, text } = await render(React.createElement(Connect()));
        for (const d of scan) expect(byId(tree, `connect-monitor-${d.id}`)).toHaveLength(1);
        expect(textOf(byId(tree, 'connect-monitor-p4-signal')[0])).toBe('Good signal');
        expect(text()).not.toMatch(/dBm/);
        expect(text()).not.toMatch(/\bID\b/);
        expect(text()).not.toContain('441d645096ae');
        const ids = new Set(tree.root.findAll((n) => typeof n.props?.testID === 'string').map((n) => n.props.testID as string));
        if (!at390) at390 = ids;
        else for (const id of at390) expect(ids).toContain(id);
      }
    } finally { setWindow(390, 844); }
  });

  test('Developer Mode (unlocked this session) adds the ID-or-name and the raw dBm', async () => {
    for (let i = 0; i < 7; i++) tapForDevMode(1000 + i * 100);
    mockScan = async (add) => { add({ id: 'p9', deviceId: '441d645096ae', name: 'BBUD-96AE', rssi: -67, kind: 'ble' }); };
    const { tree, text } = await render(React.createElement(Connect()));
    expect(textOf(byId(tree, 'connect-monitor-p9-expert')[0])).toBe('ID 441d645096ae · -67 dBm');
    expect(text()).toContain('Good signal');
  });

  test('the step strip and the hint (A.9 row 53); no page title under the header (row 55)', async () => {
    const { tree, text } = await render(React.createElement(Connect()));
    expect(text()).toContain('1 Find the monitor · 2 Set up the battery');
    expect(textOf(byId(tree, 'connect-steps-current')[0])).toBe('1 Find the monitor');
    expect(text()).toContain('Turn the ignition on once so the monitor wakes up, and stay near the car.');
    expect(text()).not.toContain('awake and advertising');
    // P7 applied row 55: the header already says "Add a monitor", so the screen has no second title.
    expect(text()).not.toContain('Nearby monitors');
    const src = fs.readFileSync(path.join(__dirname, '../src/app/connect.tsx'), 'utf8');
    expect(src).not.toMatch(/<Title>/);
  });

  test('[Scan again] is a real 44-pt secondary button, and after 12 s with nothing found the text names the one-device rule', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const { tree, text } = await render(React.createElement(Connect()));
    expect(text()).toContain('Scanning…');
    expect(byId(tree, 'connect-nothing-found')).toHaveLength(0);
    await act(async () => { jest.advanceTimersByTime(12_100); });
    await settle();
    expect(text()).toContain('0 found');
    const again = tree.root.findAll((n) => n.props?.label === 'Scan again' && typeof n.props?.onPress === 'function')[0];
    expect(again).toBeDefined();
    expect(again.props.variant).toBe('secondary');
    const host = byId(tree, 'connect-scan-again')[0];
    expect(flat(typeof host.props.style === 'function' ? host.props.style({ pressed: false }) : host.props.style).minHeight).toBeGreaterThanOrEqual(44);
    expect(text()).toContain('No monitors found. Turn the ignition on once, stay within a few metres of the car, then scan again.');
    expect(text()).toContain('A monitor connects to one phone or iPad at a time; if another device is connected to it, close the app there first.');
    await act(async () => { again.props.onPress(); });
    await settle();
    expect(text()).toContain('Scanning…');
  });

  test('a failed connect: the plain sentence; the raw error one tap away under "Details", inline in Developer Mode', async () => {
    mockScan = async (add) => { add(three[1]); };
    (fixtureStore.getState().connectTo as jest.Mock).mockImplementation(async () => {
      throw new Error('BleError: Device 7A:3F was disconnected (code 201)');
    });
    let { tree, text } = await render(React.createElement(Connect()));
    await tap(tree, 'connect-monitor-p2');
    expect(text()).toContain("Couldn't connect to BBUD-733A. Move closer and try again. If another phone or iPad is connected to it, close the app there.");
    expect(text()).not.toContain('BleError');
    expect(text()).not.toContain('code 201');
    expect(byId(tree, 'connect-error-raw')).toHaveLength(0);
    // Decision 5: the reason never leaves reach. Not every failure is range (a contract mismatch, a SQLite error), and
    // none of those reaches Problems & events, so it is one tap away for everyone.
    expect(pressableById(tree, 'connect-error-details-toggle').props.accessibilityState).toEqual({ expanded: false });
    await tap(tree, 'connect-error-details-toggle');
    expect(pressableById(tree, 'connect-error-details-toggle').props.accessibilityState).toEqual({ expanded: true });
    expect(textOf(byId(tree, 'connect-error-raw')[0])).toBe('BleError: Device 7A:3F was disconnected (code 201)');

    for (let i = 0; i < 7; i++) tapForDevMode(5000 + i * 100);
    ({ tree, text } = await render(React.createElement(Connect())));
    await tap(tree, 'connect-monitor-p2');
    expect(text()).toContain("Couldn't connect to BBUD-733A.");
    // Developer Mode: inline, no Details row.
    expect(textOf(byId(tree, 'connect-error-raw')[0])).toBe('BleError: Device 7A:3F was disconnected (code 201)');
    expect(byId(tree, 'connect-error-details-toggle')).toHaveLength(0);
  });

  test('a scan that cannot start says "Can\'t search for monitors" (A.9 row 54a), never "hardware"', async () => {
    mockScan = async () => { throw new Error('Bluetooth permission denied'); };
    const { tree, text } = await render(React.createElement(Connect()));
    expect(text()).toContain("Can't search for monitors");
    expect(text()).not.toContain("Can't search for hardware");
    expect(text()).toContain('Bluetooth permission denied. Check that Bluetooth is on');
    expect(tree.root.findAll((n) => n.props?.label === 'Open Settings' && typeof n.props?.onPress === 'function')).toHaveLength(1);
  });
});

/* =============================================================== Set up battery (A.8.11) */

describe('Set up battery', () => {
  const Commission = () => require('../src/app/commission').default;

  test('a new vehicle: the labelled step strip, Back keeps every field, and "Finish setup" is unchanged', async () => {
    setParams({ deviceId: FIX.deviceId });
    fixtureStore.setState({ fleet: [] });
    const { tree, text } = await render(React.createElement(Commission()));
    expect(text()).toContain('Vehicle · Battery · Details');
    expect(textOf(byId(tree, 'commission-steps-current')[0])).toBe('Vehicle');
    expect(byId(tree, 'commission-back')).toHaveLength(0);
    await type(tree, 'Name', 'Corolla');
    await type(tree, 'Make', 'Toyota');
    await type(tree, 'Year', '2014');
    await press(tree, 'Next');
    expect(textOf(byId(tree, 'commission-steps-current')[0])).toBe('Battery');
    // Row 51.
    expect(text()).toContain('Scanning is quickest. Most barcodes only identify the product, so check what we read against the label.');
    await act(async () => { tree.root.findAll((n) => n.props?.placeholder === 'Search group size or car make' && n.props.onChangeText)[0].props.onChangeText('94R'); });
    await settle();
    await tap(tree, 'commission-group-94R');
    await press(tree, 'Next');
    expect(textOf(byId(tree, 'commission-steps-current')[0])).toBe('Details');
    await type(tree, 'Cold cranking amps (CCA)', '760');
    await press(tree, 'AGM');
    // Last year, so that March is always on offer: this year's later months are hidden (a battery cannot have been
    // installed in the future), and pressing 'Mar' alone failed this test every January and February.
    const lastYear = String(new Date().getFullYear() - 1);
    await press(tree, lastYear);
    await press(tree, 'Mar');
    expect(control(tree, 'Finish setup')).toBeDefined();

    // Back to Battery: the group is still picked.
    await press(tree, 'Back');
    expect(byId(tree, 'commission-group-94R')[0].props.accessibilityState).toEqual({ selected: true });
    // Back to Vehicle: every field as typed.
    await press(tree, 'Back');
    expect(field(tree, 'Name').props.value).toBe('Corolla');
    expect(field(tree, 'Make').props.value).toBe('Toyota');
    expect(field(tree, 'Year').props.value).toBe('2014');
    // And forward again: the details as they were.
    await press(tree, 'Next');
    await press(tree, 'Next');
    expect(field(tree, 'Cold cranking amps (CCA)').props.value).toBe('760');
    expect(control(tree, 'AGM').props.accessibilityState).toEqual({ selected: true });
    expect(control(tree, 'Flooded / wet cell').props.accessibilityState).toEqual({ selected: false });
    expect(control(tree, 'Mar').props.accessibilityState).toEqual({ selected: true });
    expect(control(tree, lastYear).props.accessibilityState).toEqual({ selected: true });
    expect(control(tree, 'Finish setup')).toBeDefined();
  });

  test('with no unsaved input the sheet swipes as today and Cancel just closes; with some, the swipe is off and Cancel asks first', async () => {
    setParams({ deviceId: FIX.deviceId });
    fixtureStore.setState({ fleet: [] });
    const { tree } = await render(React.createElement(Commission()));
    expect(lastOptions().gestureEnabled).toBe(true);
    // Moving between steps is not input.
    await press(tree, 'Next');
    expect(lastOptions().gestureEnabled).toBe(true);
    const pressCancel = async () => {
      let header: ReactTestRenderer | null = null;
      await act(async () => { header = TestRenderer.create(lastOptions().headerLeft()); });
      mounted.add(header!);
      await tap(header!, 'commission-cancel');
    };
    await pressCancel();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(router().back).toHaveBeenCalledTimes(1);

    await press(tree, 'Back');
    await type(tree, 'Name', 'Corolla');
    expect(lastOptions().gestureEnabled).toBe(false);
    await pressCancel();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, , buttons] = alertSpy.mock.calls[0];
    expect(title).toBe('Discard setup?');
    expect((buttons as any[]).map((b) => b.text)).toEqual(['Keep editing', 'Discard']);
    expect(router().back).toHaveBeenCalledTimes(1);          // asking is not leaving
    await act(async () => { (buttons as any[])[1].onPress(); });
    expect(router().back).toHaveBeenCalledTimes(2);

    // Typing it back the way it was is no unsaved input.
    await type(tree, 'Name', '');
    expect(lastOptions().gestureEnabled).toBe(true);
  });

  test('the guard uses setOptions only: no usePreventRemove, no beforeRemove', () => {
    const raw = fs.readFileSync(path.join(__dirname, '../src/app/commission.tsx'), 'utf8');
    // Code only: the comment that says why not is allowed to name them.
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(src).not.toMatch(/usePreventRemove|beforeRemove|addListener\(\s*['"]beforeRemove/);
    expect(src).toMatch(/setOptions\?\.\(\{\s*gestureEnabled: !guarded/);
    // scanIdentity.test.ts:68's pattern is still there.
    expect(src).toMatch(/commissionDeviceId\(\s*params\.deviceId/);
  });

  test('five ChoiceChips groups, each chip 44 pt effective; "More details" is closed for a fresh battery', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const { tree, text } = await render(React.createElement(Commission()));
    await press(tree, 'Next');
    const more = byId(tree, 'commission-more-toggle')[0];
    expect(more.props.accessibilityState).toEqual({ expanded: false });
    expect(text()).not.toContain('Capacity (Ah)');
    expect(text()).not.toContain('Rating standard on the label');
    await openVehicleDisclosures(tree); await settle();
    const groups = tree.root.findAll((n) => n.props?.accessibilityRole === 'radiogroup' && typeof n.type === 'string');
    expect(groups.map((g) => g.props.testID).sort()).toEqual(
      ['commission-cca-source', 'commission-chem', 'commission-month', 'commission-standard', 'commission-year']);
    const chips = tree.root.findAll((n) => n.props?.accessibilityRole === 'radio' && typeof n.type === 'string'
      && /^commission-(chem|cca-source|month|standard|year)-/.test(n.props.testID ?? ''));
    expect(chips.length).toBeGreaterThan(20);
    for (const c of chips) {
      const st = flat(typeof c.props.style === 'function' ? c.props.style({ pressed: false }) : c.props.style);
      const slop = c.props.hitSlop ?? {};
      expect((st.minHeight ?? 0) + (slop.top ?? 0) + (slop.bottom ?? 0)).toBeGreaterThanOrEqual(44);
    }
    // Inside More details now.
    expect(text()).toContain('Capacity (Ah)');
    expect(text()).toContain('Brand (optional)');
  });

  test('battery type: the plain sentence (row 52), the original verbatim under "Why this matters"', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const { tree, text } = await render(React.createElement(Commission()));
    await press(tree, 'Next');
    expect(text()).toContain('Pick the type printed on the battery. The wrong type can make the charge read about 10–15% off.');
    expect(text()).not.toContain('This is not cosmetic');
    expect(byId(tree, 'commission-type-why-toggle')[0].props.accessibilityState).toEqual({ expanded: false });
    await openVehicleDisclosures(tree); await settle();
    expect(text()).toContain('This is not cosmetic — an AGM battery rests about 0.15 V higher than a flooded one at the same charge, so the wrong setting reads roughly 10–15% low all the time.');
  });

  test('replacing a battery starts at Battery even when asked for the vehicle step', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1', step: 'vehicle' });
    const { text } = await render(React.createElement(Commission()));
    expect(text()).toContain('New battery');
    expect(text()).toContain('Battery · Details');
    expect(text()).not.toContain('Which vehicle?');
  });

  test('Edit vehicle details (step: vehicle): pre-filled; Save calls DB.updateVehicle, which advances updated_at, then refreshes and pushes', async () => {
    setParams({ vehicleId: FIX.vehicleId, step: 'vehicle' });
    const before = (await DB.getVehicle(FIX.vehicleId))!;
    const batteryBefore = await DB.currentBattery(FIX.vehicleId);
    const { tree, text } = await render(React.createElement(Commission()));
    expect(text()).toContain('Vehicle details');
    expect(byId(tree, 'commission-steps')).toHaveLength(0);          // one step, no strip
    expect(field(tree, 'Name').props.value).toBe(FIX.vehicleName);
    expect(field(tree, 'Make').props.value).toBe('Ford');
    expect(field(tree, 'Model').props.value).toBe('Falcon');
    expect(field(tree, 'Year').props.value).toBe('2009');
    expect(lastOptions().title).toBe('Edit vehicle');
    expect(() => control(tree, 'Finish setup')).toThrow();
    await type(tree, 'Name', 'Falcon XR6');
    expect(lastOptions().gestureEnabled).toBe(false);

    const update = jest.spyOn(DB, 'updateVehicle');
    const updateBattery = jest.spyOn(DB, 'updateBattery');
    // A minute later than the row's stamp, so "advanced" cannot pass on a tie.
    const now = jest.spyOn(Date, 'now').mockReturnValue((before.updated_at + 60) * 1000);
    try {
      await press(tree, 'Save');
    } finally { now.mockRestore(); }
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(FIX.vehicleId, { name: 'Falcon XR6', make: 'Ford', model: 'Falcon', year: 2009 });
    const after = (await DB.getVehicle(FIX.vehicleId))!;
    expect(after.name).toBe('Falcon XR6');
    expect(after.updated_at).toBeGreaterThan(before.updated_at);
    expect(after.created_at).toBe(before.created_at);
    expect(fixtureStore.getState().refreshFleet).toHaveBeenCalled();
    expect(fixtureStore.getState().pushToCloud).toHaveBeenCalled();
    expect(router().back).toHaveBeenCalledTimes(1);
    // The battery and the board are not touched by a rename.
    expect(updateBattery).not.toHaveBeenCalled();
    expect(await DB.currentBattery(FIX.vehicleId)).toEqual(batteryBefore);
    update.mockRestore(); updateBattery.mockRestore();
    await DB.updateVehicle(FIX.vehicleId, { name: FIX.vehicleName });
  });

  test('editing a vehicle: Cancel with unsaved input asks "Discard setup?" too (A.8.11, every path)', async () => {
    setParams({ vehicleId: FIX.vehicleId, step: 'vehicle' });
    const { tree } = await render(React.createElement(Commission()));
    await type(tree, 'Name', 'Falcon XR6');
    let header: ReactTestRenderer | null = null;
    await act(async () => { header = TestRenderer.create(lastOptions().headerLeft()); });
    mounted.add(header!);
    await tap(header!, 'commission-cancel');
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe('Discard setup?');
    expect(router().back).not.toHaveBeenCalled();
  });

  test('editing the battery: "More details" opens when it holds a saved rating standard, and the EN caveat shows', async () => {
    const f = fixtureStore.getState().fleet[0];
    fixtureStore.setState({ fleet: [{ ...f, battery: { ...f.battery, rating_standard: 'EN', rated_ah: null, brand: null } }] });
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId });
    const { tree, text } = await render(React.createElement(Commission()));
    await press(tree, 'Next');
    expect(pressableById(tree, 'commission-more-toggle').props.accessibilityState).toEqual({ expanded: true });
    expect(text()).toContain('EN ratings are measured differently from SAE CCA; health compares them as if SAE, with no conversion, and says so.');
  });

  test('editing the battery: "More details" opens for a CCA recorded as read off the label', async () => {
    const f = fixtureStore.getState().fleet[0];
    fixtureStore.setState({ fleet: [{ ...f, battery: { ...f.battery, rated_cca_source: 'label', rated_ah: null, brand: null } }] });
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId });
    const { tree } = await render(React.createElement(Commission()));
    await press(tree, 'Next');
    expect(pressableById(tree, 'commission-more-toggle').props.accessibilityState).toEqual({ expanded: true });
    expect(control(tree, 'Read off the label').props.accessibilityState).toEqual({ selected: true });
  });

  test('editing the battery: "More details" stays closed when it holds nothing saved', async () => {
    const f = fixtureStore.getState().fleet[0];
    fixtureStore.setState({ fleet: [{ ...f, battery: { ...f.battery, rated_ah: null, brand: null, rating_standard: null, rated_cca_source: 'user' } }] });
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId });
    const { tree } = await render(React.createElement(Commission()));
    await press(tree, 'Next');
    expect(pressableById(tree, 'commission-more-toggle').props.accessibilityState).toEqual({ expanded: false });
  });

  test('the battery step still opens first for an existing vehicle with no step param (today\'s edit)', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId });
    const { text } = await render(React.createElement(Commission()));
    expect(text()).toContain('Which battery?');
    expect(text()).not.toContain('Which vehicle?');
  });

  test('colours: the selected group row and the chips use the tint and text tokens, no string-concatenated alpha', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/app/commission.tsx'), 'utf8');
    expect(src).not.toMatch(/\+ '22'|'#fff'/);
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const { tree } = await render(React.createElement(Commission()));
    await act(async () => { tree.root.findAll((n) => n.props?.placeholder === 'Search group size or car make' && n.props.onChangeText)[0].props.onChangeText('94R'); });
    await settle();
    await tap(tree, 'commission-group-94R');
    const row = flat(byId(tree, 'commission-group-94R')[0].props.style);
    expect(row.backgroundColor).toBe(lightTheme.goodTint);
    expect(row.borderColor).toBe(lightTheme.goodText);
    expect(row.minHeight).toBeGreaterThanOrEqual(44);
  });
});

/* =============================================================== Scan (A.8.12) */

describe('Scan', () => {
  const Scan = () => require('../src/app/scan').default;

  test('the raw code and its symbology wait under "Details"', async () => {
    const { tree, text } = await render(React.createElement(Scan()));
    expect(byId(tree, 'scan-panel')).toHaveLength(1);
    await act(async () => { mockCameraProps.onBarcodeScanned({ type: 'ean13', data: '0012345678905' }); });
    await settle();
    expect(text()).toContain('Scanned');
    expect(text()).not.toContain('0012345678905');
    expect(pressableById(tree, 'scan-details-toggle').props.accessibilityState).toEqual({ expanded: false });
    await tap(tree, 'scan-details-toggle');
    expect(textOf(byId(tree, 'scan-raw-code')[0])).toBe('0012345678905');
    expect(text()).toMatch(/Code \(ean13\)/i);
  });
});
