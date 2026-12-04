/**
 * OPEN_WORK E49 (Chris, 2026-12-03: "can you add the ability to change the name of a vehicle in the mobile app").
 *
 * The whole path on the REAL store and src/db (test-utils/storeHarness), with the three real screens: the vehicle
 * screen's Manage this vehicle > Edit vehicle details opens Set up at the vehicle step (spec A.8.2, C.7); Set up saves
 * the new name through DB.updateVehicle and refreshes the fleet; then My vehicles and the vehicle screen, which stayed
 * mounted under the sheet as it does on the phone, both print the new name. Nothing here is a production row.
 */
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

// Required after loadStore (its resetModules): the screens must share this React.
let React: typeof import('react');
let TestRenderer: typeof import('react-test-renderer');
let act: typeof import('react-test-renderer').act;

jest.setTimeout(120_000);
const mockSetOptions = jest.fn();
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), dismissTo: jest.fn() };
  return {
    __params: params, __router: router,
    // Each screen keeps the params it was opened with, as a pushed route does: the vehicle screen stays mounted under
    // Set up, and must not start reading Set up's params.
    useLocalSearchParams: () => R.useState(() => ({ ...params.current }))[0],
    useRouter: () => router,
    useNavigation: () => ({ setOptions: mockSetOptions }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  getBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
}));
jest.mock('react-native-maps', () => ({}));
jest.mock('expo-camera', () => ({ CameraView: () => null, useCameraPermissions: () => [{ granted: true }, jest.fn(), jest.fn()] }));
jest.mock('expo-haptics', () => ({ notificationAsync: jest.fn(), selectionAsync: jest.fn(), NotificationFeedbackType: { Success: 0 } }));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

async function settle(n = 10) {
  for (let i = 0; i < n; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise<void>((r) => setImmediate(r)); });
  }
}
function treeText(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(treeText).join(' ');
  return treeText(node.children ?? null);
}
const router = () => require('expo-router').__router as Record<'push' | 'back', jest.Mock>;
const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };
/** The titles given to a header since `from` (the vehicle screen's is its vehicle's name; Set up's is "Edit vehicle"). */
const titlesSince = (from: number) => mockSetOptions.mock.calls.slice(from).map((c) => c[0]?.title).filter((x) => typeof x === 'string');

async function mount(el: React.ReactElement): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(el); });
  await settle();
  return tree;
}
const pressable = (tree: ReactTestRenderer, pred: (n: ReactTestInstance) => boolean) => {
  const hit = tree.root.findAll((n) => typeof n.props?.onPress === 'function' && pred(n))[0];
  if (!hit) throw new Error('no such control');
  return hit;
};
async function press(n: ReactTestInstance) { await act(async () => { await n.props.onPress(); }); await settle(); }

describe('E49: rename a vehicle from its screen', () => {
  let h: StoreHarness | null = null;
  afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

  test('Edit vehicle details opens the vehicle step; Save renames it, and My vehicles and the vehicle screen show the new name', async () => {
    h = loadStore();
    React = require('react');
    TestRenderer = require('react-test-renderer');
    act = TestRenderer.act;

    const vehicleId = await h.DB.createVehicle({ name: 'Test Falcon', make: 'Ford', model: 'Falcon', year: 2009 });
    await h.DB.createBattery({ vehicle_id: vehicleId, chemistry: 0, rated_cca: 600, rated_ah: 60 });
    await h.useApp.getState().refreshFleet();
    expect(h.useApp.getState().fleet.map((f) => f.vehicle.name)).toEqual(['Test Falcon']);

    // The vehicle screen, opened as My vehicles opens it. It stays mounted while Set up is on top, as on the phone.
    setParams({ id: vehicleId });
    const vehicle = await mount(React.createElement(require('../src/app/vehicle/[id]').default));
    expect([...new Set(titlesSince(0))]).toEqual(['Test Falcon']);
    await press(pressable(vehicle, (n) => n.props.testID === 'vehicle-manage-toggle'));
    await press(pressable(vehicle, (n) => n.props.testID === 'vehicle-edit-details'));
    const pushed = router().push.mock.calls.at(-1)![0];
    expect(pushed).toEqual({ pathname: '/commission', params: { vehicleId, step: 'vehicle' } });

    // Set up, with exactly the params the row pushed: the vehicle step alone, pre-filled.
    setParams(pushed.params);
    const setup = await mount(React.createElement(require('../src/app/commission').default));
    const name = () => setup.root.findAll((n) => n.props?.accessibilityLabel === 'Name' && typeof n.props?.onChangeText === 'function')[0];
    expect(name().props.value).toBe('Test Falcon');
    expect(treeText(setup.toJSON())).toContain('Vehicle details');
    await act(async () => { name().props.onChangeText('Falcon XR6'); });
    await settle();
    const beforeSave = mockSetOptions.mock.calls.length;
    await press(pressable(setup, (n) => n.props.label === 'Save'));
    expect(router().back).toHaveBeenCalledTimes(1);
    await act(async () => { setup.unmount(); });

    // The database, the store's fleet, and both screens.
    expect((await h.DB.getVehicle(vehicleId))!.name).toBe('Falcon XR6');
    expect(h.useApp.getState().fleet.map((f) => f.vehicle.name)).toEqual(['Falcon XR6']);
    await settle();
    // The vehicle screen under the sheet retitles itself from the refreshed fleet, without a remount.
    expect(titlesSince(beforeSave)).toContain('Falcon XR6');
    expect(titlesSince(beforeSave)).not.toContain('Test Falcon');
    await act(async () => { vehicle.unmount(); });

    setParams({});
    const home = await mount(React.createElement(require('../src/app/(tabs)/index').default));
    const cards = home.root.findAll((n) => n.props?.testID === 'fleet-card' && typeof n.type === 'string');
    expect(cards).toHaveLength(1);
    const text = treeText(home.toJSON());
    expect(text).toContain('Falcon XR6');
    expect(text).not.toContain('Test Falcon');
    await act(async () => { home.unmount(); });
    await settle();
  });
});
