/**
 * The WiFi uplink on the screens, rendered (no device, no simulator UI): the
 * setup screen in each of its board states, the vehicle screen's "Via WiFi"
 * card, Diagnostics' flash and uplink rows, and the firmware screen's channel.
 *
 * ⚠️ A RENDER IN JEST IS NOT THE SCREEN ON A PHONE. These prove the screens
 * mount, branch on what the board says and print the honest sentences; they
 * cannot prove layout, the keyboard, or the password field's autofill
 * behaviour on iOS. That is for Chris, on the bench (plan B2-B4).
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(60_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({ supabase: () => null, isCloudConfigured: () => false, ensureSession: async () => null }));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
jest.mock('../src/lib/deviceUplink', () => ({
  ...jest.requireActual('../src/lib/deviceUplink'),
  fetchDeviceLive: jest.fn(async () => null),
  mintUplinkToken: jest.fn(async () => { throw new Error('must not mint in a render test'); }),
}));
jest.mock('../src/lib/firmwareUpdate', () => ({
  ...jest.requireActual('../src/lib/firmwareUpdate'),
  checkForUpdate: jest.fn(async () => ({ state: 'no_releases' })),
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __params: params,
    __router: router,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({}));
jest.mock('react-native-maps', () => ({}));
jest.mock('expo-camera', () => ({}));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import { decodeWifiLink } from '../src/device/codec';
import { fetchDeviceLive } from '../src/lib/deviceUplink';
import { checkForUpdate } from '../src/lib/firmwareUpdate';
import { WIFI_PROMPT_DISMISSED_SCOPE, forgetBoardWifi } from '../src/state/boardWifi';
import { resetPushGuard } from '../src/ui/nav';
import { TFlag } from '../src/device/contract';
import { flashRowText } from '../src/app/diagnostics';
import { parkedCurrentText } from '../src/domain/vehicleView';
import { FIX, fixtureStore, fixtureTransport, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import FW from './fixtures/firmware_vectors.json';

const unhex = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const WIFI16 = decodeWifiLink(unhex((FW.vectors as any).wifiLinkOk.hex));
const UNCONFIGURED = decodeWifiLink(unhex((FW.vectors as any).wifiLinkUnconfigured.hex));
const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}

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
async function renderTree(el: React.ReactElement): Promise<{ tree: ReactTestRenderer; text: () => string }> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  mounted.add(tree!);
  await settle();
  return { tree: tree!, text: () => textOf(tree!.toJSON()).replace(/\s+/g, ' ') };
}
async function render(el: React.ReactElement): Promise<string> {
  return (await renderTree(el)).text();
}
/** Press the control with this Button label (as screensDiag.smoke does). */
async function press(tree: ReactTestRenderer, label: string) {
  const hits = tree.root.findAll((n) => n.props?.label === label && typeof n.props?.onPress === 'function');
  if (!hits.length) throw new Error(`no control labelled ${label}`);
  await act(async () => { await hits[0].props.onPress(); });
  await settle();
}
const routerMock = () => require('expo-router').__router as { push: jest.Mock; replace: jest.Mock; back: jest.Mock };

/** The fixture board, as a wifi16 build (or a 4 MB one with `link` null). */
function connectBoard(link: typeof WIFI16 | null, flashMb = 16) {
  const t = fixtureTransport({ firmware: '0.35.0' });
  t.wifiLink = link;
  t.info = { ...t.info, flashMb };
  fixtureStore.setState({ transport: t });
  return t;
}

beforeAll(async () => {
  for (const m of ['../src/app/wifi', '../src/app/vehicle/[id]', '../src/app/diagnostics', '../src/app/firmware', '../src/app/commission']) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);

beforeEach(() => {
  resetFixture(); setParams({}); forgetBoardWifi(); resetPushGuard();
  const r = routerMock(); r.push.mockClear(); r.replace.mockClear(); r.back.mockClear();
  (fetchDeviceLive as jest.Mock).mockReset().mockResolvedValue(null);
  (checkForUpdate as jest.Mock).mockClear();
});

afterEach(async () => { await unmountAll(); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

describe('the WiFi setup screen', () => {
  const W = () => require('../src/app/wifi').default;

  test('not connected: connect first, and nothing else', async () => {
    fixtureStore.setState({ connection: { phase: 'disconnected' }, transport: null });
    const text = await render(React.createElement(W()));
    expect(text).toContain('Connect to the monitor first');
    expect(text).not.toContain('Scan');
    expect(text).not.toContain('Forget WiFi');
  });

  test('a 4 MB build: "no WiFi", the flash size, and the wifi16 build over USB once', async () => {
    connectBoard(null, 4);
    const text = await render(React.createElement(W()));
    expect(text).toContain("This monitor's firmware has no WiFi");
    expect(text).toContain('4 MB of flash memory');
    expect(text).toContain('over USB once');
    expect(text).not.toContain('Scan');
  });

  test('a 16 MB module on the 4 MB build: big enough, but still no WiFi', async () => {
    connectBoard(null, 16);
    const text = await render(React.createElement(W()));
    expect(text).toContain("This monitor's firmware has no WiFi");
    expect(text).toContain('This module is big enough');
  });

  test('a wifi16 board that works: its network, state, result and the honest notes', async () => {
    connectBoard(WIFI16);
    const text = await render(React.createElement(W()));
    expect(text).toContain('WiFi on this monitor');
    expect(text).toContain('Working');
    expect(text).toContain('ImpulseLab');
    expect(text).toContain('Connected and sent a snapshot to the cloud.');
    expect(text).toContain('fair (-63 dBm)');
    expect(text).toContain('Networks the monitor can see');
    expect(text).toContain('Test again');
    expect(text).toContain('Forget WiFi');
    expect(text).toContain('every 15 minutes while parked');
    expect(text).toContain('without encryption');
  });

  test('an unconfigured wifi16 board: set up, no Test again / Forget yet', async () => {
    connectBoard(UNCONFIGURED);
    const text = await render(React.createElement(W()));
    expect(text).toContain('Not set up');
    expect(text).toContain('Set up');
    expect(text).not.toContain('Forget WiFi');
  });

  test('opened for another board than the one connected: refuses', async () => {
    connectBoard(WIFI16);
    setParams({ deviceId: 'aabbccddeeff' });
    const text = await render(React.createElement(W()));
    expect(text).toContain('A different monitor is connected');
    expect(text).not.toContain('Forget WiFi');
  });
});

describe('the vehicle screen\'s "Via WiFi" card', () => {
  const V = () => require('../src/app/vehicle/[id]').default;
  const snapshot = (ageS: number) => ({
    deviceId: FIX.deviceId, receivedAtMs: Date.now() - ageS * 1000,
    telemetry: { uptimeMs: 1, volts: 12.47, amps: -0.031, tempC: 17.25, soc: null, soh: null, netAh: 0, crankCount: 3,
      flags: TFlag.AT_REST, receivedAt: Date.now() - ageS * 1000 },
    telemetryError: null, rssi: -71, firmware: '0.35.0', variant: 1, consecutiveFails: 0, timeSynced: true, freeHeap: 80000,
  });

  test('no BLE link: the snapshot with its age, never "Right now"', async () => {
    fixtureStore.setState({ connection: { phase: 'disconnected' } });
    (fetchDeviceLive as jest.Mock).mockResolvedValue(snapshot(180));
    setParams({ id: FIX.vehicleId });
    const text = await render(React.createElement(V()));
    expect(fetchDeviceLive).toHaveBeenCalledWith(FIX.deviceId);
    expect(text).toContain('Via WiFi · 3 min ago');
    expect(text).toContain('not a live reading');
    expect(text).toContain('12.47');
    expect(text).not.toContain('Right now');
    expect(text).not.toContain('Nothing newer for');
  });

  test('E52: a parked snapshot under 0.5 A shows no current figure, the reason instead; a parked load is shown with its ±', async () => {
    fixtureStore.setState({ connection: { phase: 'disconnected' } });
    (fetchDeviceLive as jest.Mock).mockResolvedValue(snapshot(180));   // parked, 31 mA out of the battery
    setParams({ id: FIX.vehicleId });
    const parked = (await render(React.createElement(V()))).replace(/\s+/g, ' ');
    expect(parked).toContain('Via WiFi · 3 min ago');
    expect(parked).toContain('not shown while parked');
    expect(parked).toContain(parkedCurrentText());
    expect(parked).not.toMatch(/instant reading|31 mA|-31\b/);

    const load = snapshot(180);
    (fetchDeviceLive as jest.Mock).mockResolvedValue({ ...load, telemetry: { ...load.telemetry, amps: -0.8 } });
    const shown = (await render(React.createElement(V()))).replace(/\s+/g, ' ');
    expect(shown).toMatch(/instant reading, 800 mA ± [\d.]+ m?A out of the battery \(not a verdict\)/);
    expect(shown).not.toContain(parkedCurrentText());
  });

  test('an old snapshot says it is old, and what that can mean', async () => {
    fixtureStore.setState({ connection: { phase: 'disconnected' } });
    (fetchDeviceLive as jest.Mock).mockResolvedValue(snapshot(2 * 3600));
    setParams({ id: FIX.vehicleId });
    const text = await render(React.createElement(V()));
    expect(text).toContain('Old');
    expect(text).toContain('Nothing newer for 2.0 h');
    expect(text).toContain('not current ones');
  });

  test('BLE live: the live card only - the cloud is not even asked', async () => {
    (fetchDeviceLive as jest.Mock).mockResolvedValue(snapshot(10));
    setParams({ id: FIX.vehicleId });
    const text = await render(React.createElement(V()));
    expect(text).toContain('Right now');
    expect(text).not.toContain('Via WiFi');
    expect(fetchDeviceLive).not.toHaveBeenCalled();
  });

  test('BLE live on a wifi16 board: a WiFi setup button, and the update check asks stable-wifi16', async () => {
    connectBoard(WIFI16);
    setParams({ id: FIX.vehicleId });
    const text = await render(React.createElement(V()));
    expect(text).toContain('WiFi setup');
    const channels = (checkForUpdate as jest.Mock).mock.calls.map((c) => c[1]);
    expect(channels).toContain('stable-wifi16');
  });

  test('BLE live on a 4 MB board: no WiFi setup button, and the update check asks stable', async () => {
    connectBoard(null, 4);
    setParams({ id: FIX.vehicleId });
    const text = await render(React.createElement(V()));
    expect(text).not.toContain('WiFi setup');
    const channels = (checkForUpdate as jest.Mock).mock.calls.map((c) => c[1]);
    expect(channels.length).toBeGreaterThan(0);
    expect(channels.every((c) => c === 'stable')).toBe(true);
  });
});

describe('Diagnostics', () => {
  const D = () => require('../src/app/diagnostics').default;

  test('the flash row says whether THIS FIRMWARE carries WiFi, not only whether the module could', () => {
    expect(flashRowText(16, WIFI16)).toMatch(/16 MB — WiFi build \(wifi16\)/);
    expect(flashRowText(16, null)).toMatch(/room for WiFi, but this firmware has none/);
    expect(flashRowText(4, null)).toBe('4 MB — too small for WiFi');
    expect(flashRowText(16, undefined)).toMatch(/checking for WiFi/);
    expect(flashRowText(16, null, 'CRC mismatch')).toMatch(/could not read the WiFi characteristic \(CRC mismatch\)/);
    expect(flashRowText(0, null)).toBe('not reported (firmware < 0.19.0)');
  });

  test('a wifi16 board: the uplink rows the bench test reads, and the link to setup', async () => {
    connectBoard(WIFI16);
    const text = await render(React.createElement(D()));
    expect(text).toContain('WiFi build (wifi16)');
    expect(text).toContain('WiFi setup');
    expect(text).toContain('Heap before last attempt 81234 B');
    expect(text).toContain('Lowest heap during it 30112 B');
    expect(text).toContain('Last result Ok (1)');
    // Status's WiFi byte (0 on every firmware) is not shown as the uplink's state.
    expect(text).not.toContain('WiFi Disabled');
  });

  test('a 4 MB board: no uplink rows', async () => {
    connectBoard(null, 4);
    const text = await render(React.createElement(D()));
    expect(text).toContain('4 MB — too small for WiFi');
    expect(text).not.toContain('Heap before last attempt');
  });
});

describe('the firmware screen asks the board which channel', () => {
  const F = () => require('../src/app/firmware').default;

  test('a connected wifi16 board: stable-wifi16, with its 3 MiB slot', async () => {
    connectBoard(WIFI16);
    setParams({ deviceId: FIX.deviceId });
    const text = await render(React.createElement(F()));
    const calls = (checkForUpdate as jest.Mock).mock.calls;
    expect(calls[calls.length - 1].slice(1)).toEqual(['stable-wifi16', { slotBytes: 3145728 }]);
    expect(text).toContain('WiFi build (wifi16)');
    expect(text).toContain('stable-wifi16');
  });

  test('a connected 4 MB board: stable, no slot limit', async () => {
    connectBoard(null, 4);
    setParams({ deviceId: FIX.deviceId });
    const text = await render(React.createElement(F()));
    const calls = (checkForUpdate as jest.Mock).mock.calls;
    expect(calls[calls.length - 1].slice(1)).toEqual(['stable', { slotBytes: null }]);
    expect(text).toContain('4 MB build (no WiFi)');
  });
});

describe('commissioning offers WiFi setup for a wifi16 board (lead, 2026-10-22)', () => {
  const C = () => require('../src/app/commission').default;

  /** A board new to this phone, connected, being commissioned onto a NEW vehicle. */
  function newBoard(id: string, link: typeof WIFI16 | null) {
    const t = fixtureTransport({ firmware: '0.35.0' });
    t.info = { ...t.info, deviceId: id, flashMb: link ? 16 : 4 };
    t.wifiLink = link;
    fixtureStore.setState({ transport: t, activeDeviceId: id, activeVehicleId: null });
    setParams({ deviceId: id });
  }

  test('new vehicle + wifi16 board: the optional step; "Set up WiFi" goes to the vehicle, then setup on top', async () => {
    newBoard('aabbccddee01', UNCONFIGURED);
    const { tree, text } = await renderTree(React.createElement(C()));
    await press(tree, 'Next');
    await press(tree, 'Next');
    await press(tree, 'Finish setup');
    expect(text()).toContain('Report over WiFi too?');
    expect(text()).toContain("This monitor can report over WiFi when your phone isn't near the car - set it up now?");
    const r = routerMock();
    expect(r.replace).not.toHaveBeenCalled();      // the step waits for an answer
    await press(tree, 'Set up WiFi');
    expect(r.replace).toHaveBeenCalledTimes(1);
    expect(String(r.replace.mock.calls[0][0])).toMatch(/^\/vehicle\//);
    expect(r.push).toHaveBeenCalledWith({ pathname: '/wifi', params: { deviceId: 'aabbccddee01' } });
    // And the vehicle replaced this form BEFORE setup was pushed, so backing out of setup lands on the vehicle.
    expect(r.replace.mock.invocationCallOrder[0]).toBeLessThan(r.push.mock.invocationCallOrder[0]);
  });

  test('"Not now" goes straight to the vehicle, and the vehicle screen\'s card will not ask again', async () => {
    newBoard('aabbccddee02', UNCONFIGURED);
    const { tree } = await renderTree(React.createElement(C()));
    await press(tree, 'Next');
    await press(tree, 'Next');
    await press(tree, 'Finish setup');
    await press(tree, 'Not now');
    const r = routerMock();
    expect(String(r.replace.mock.calls[0][0])).toMatch(/^\/vehicle\//);
    expect(r.push).not.toHaveBeenCalled();
    expect(await DB.syncWatermark(WIFI_PROMPT_DISMISSED_SCOPE, 'aabbccddee02')).toBeGreaterThan(0);
  });

  test('new vehicle + 4 MB board: nothing changes - straight to the vehicle', async () => {
    newBoard('aabbccddee03', null);
    const { tree, text } = await renderTree(React.createElement(C()));
    await press(tree, 'Next');
    await press(tree, 'Next');
    await press(tree, 'Finish setup');
    expect(text()).not.toContain('Report over WiFi');
    expect(String(routerMock().replace.mock.calls[0][0])).toMatch(/^\/vehicle\//);
    expect(routerMock().push).not.toHaveBeenCalled();
  });

  test('battery replacement (replace=1) on a wifi16 board: no offer - the monitor did not change', async () => {
    connectBoard(UNCONFIGURED);
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const { tree, text } = await renderTree(React.createElement(C()));
    await press(tree, 'Next');
    await press(tree, 'Finish setup');
    expect(text()).not.toContain('Report over WiFi');
    expect(routerMock().replace).toHaveBeenCalledWith(`/vehicle/${FIX.vehicleId}`);
    expect(routerMock().push).not.toHaveBeenCalled();
  });
});

describe('the vehicle screen\'s "WiFi reporting is available" card', () => {
  const V = () => require('../src/app/vehicle/[id]').default;
  beforeEach(async () => { await DB.setSyncWatermark(WIFI_PROMPT_DISMISSED_SCOPE, FIX.deviceId, 0); });

  test('connected, wifi16, unconfigured: shown; "Not now" hides it for this device, and it stays hidden', async () => {
    connectBoard(UNCONFIGURED);
    setParams({ id: FIX.vehicleId });
    const { tree, text } = await renderTree(React.createElement(V()));
    expect(text()).toContain('WiFi reporting is available for this monitor');
    await press(tree, 'Set up');
    expect(routerMock().push).toHaveBeenCalledWith({ pathname: '/wifi', params: { deviceId: FIX.deviceId } });
    await press(tree, 'Not now');
    expect(text()).not.toContain('WiFi reporting is available');
    expect(await DB.syncWatermark(WIFI_PROMPT_DISMISSED_SCOPE, FIX.deviceId)).toBeGreaterThan(0);
    const again = await render(React.createElement(V()));
    expect(again).not.toContain('WiFi reporting is available');
  });

  test('configured: not shown', async () => {
    connectBoard(WIFI16);
    setParams({ id: FIX.vehicleId });
    expect(await render(React.createElement(V()))).not.toContain('WiFi reporting is available');
  });

  test('a 4 MB board: not shown', async () => {
    connectBoard(null, 4);
    setParams({ id: FIX.vehicleId });
    expect(await render(React.createElement(V()))).not.toContain('WiFi reporting is available');
  });
});
