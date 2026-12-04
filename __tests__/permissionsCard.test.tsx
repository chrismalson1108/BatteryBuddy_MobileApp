/**
 * E41: Settings › Permissions. Chris, 2026-11-12: "I want to be able to just go into settings and then enable
 * everything that the mobile app could use to be using it at its fullest potential."
 *
 * Pins the card: every permission the app uses (Bluetooth, location, notifications, the camera) with its plain status
 * and a button that goes through enablePermission; "Turn on everything" goes through enableAll and shows its line;
 * Background App Refresh is described and never given a status the app cannot read; and the card is first in
 * Settings, in place of the old Trip routes card.
 */
import React from 'react';
import { Alert } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('../src/lib/permissions', () => ({
  ...jest.requireActual('../src/lib/permissions'),
  readAllPermissions: jest.fn(),
  enablePermission: jest.fn(async () => 'granted'),
  enableAll: jest.fn(),
  openAppSettings: jest.fn(async () => {}),
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    useRouter: () => router,
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
  };
});
// For the Settings screen itself (as settingsSyncNow.test.tsx).
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({ supabase: () => null, isCloudConfigured: () => true, signOutCloud: async () => {} }));
jest.mock('../src/lib/sync', () => ({ syncToCloud: jest.fn(), isTransportFailure: () => false }));
jest.mock('../src/lib/account', () => ({ accountState: async () => ({ kind: 'linked', email: 'a@b.c' }) }));
jest.mock('../src/lib/export', () => ({ exportCsv: jest.fn(async () => null) }));
jest.mock('expo-updates', () => ({ isEmbeddedLaunch: true, updateId: null, createdAt: null }));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
// The scan screen: the camera refused on an earlier launch (iOS will not ask again).
jest.mock('expo-camera', () => {
  const cam = { granted: false, canAskAgain: false, status: 'denied' };
  const get = jest.fn(async () => cam);
  return { __cam: cam, __get: get, CameraView: () => null, useCameraPermissions: () => [cam, jest.fn(), get] };
});
jest.mock('expo-haptics', () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: 0 } }));

import * as P from '../src/lib/permissions';
import { PermissionsCard, permissionAction } from '../src/ui/PermissionsCard';
import { resetFixture } from '../test-utils/storeFixture';

const read = P.readAllPermissions as jest.Mock;
const enable = P.enablePermission as jest.Mock;
const enableAll = P.enableAll as jest.Mock;

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');

async function settle() {
  for (let i = 0; i < 6; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

let tree: ReactTestRenderer | null = null;
async function mount(snap: P.PermissionSnapshot): Promise<ReactTestRenderer> {
  read.mockResolvedValue(snap);
  await act(async () => { tree = TestRenderer.create(<PermissionsCard />); });
  await settle();
  return tree!;
}
/** One permission's row: its status (the KeyValue's value) and its button's label, or null. */
function row(r: ReactTestRenderer, key: P.PermissionKey) {
  const view = r.root.findAll((n) => n.props?.testID === `permission-${key}` && (n.type as unknown) === 'View')[0];
  const kv = view.findAll((n) => typeof n.props?.k === 'string' && typeof n.props?.v === 'string')[0];
  const button = view.findAll((n) => n.props?.testID === `permission-${key}-enable` && typeof n.props?.onPress === 'function')[0];
  return { status: kv.props.v as string, button: button ? (button.props.label as string) : null, press: () => button.props.onPress() };
}

beforeEach(() => { jest.clearAllMocks(); });
afterEach(async () => {
  if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); }
});

describe('the Permissions card', () => {
  it('shows each permission\'s plain status, and a button only where there is something to do', async () => {
    const r = await mount({ bluetooth: 'undetermined', location: 'while-using', notifications: 'denied', camera: 'granted', precise: true });
    expect(row(r, 'bluetooth')).toMatchObject({ status: 'Not asked yet', button: 'Allow Bluetooth' });
    expect(row(r, 'location')).toMatchObject({ status: 'While using the app', button: 'Allow "Always"' });
    expect(row(r, 'notifications')).toMatchObject({ status: 'Off', button: 'Open Settings' });
    expect(row(r, 'camera')).toMatchObject({ status: 'Allowed', button: null });
    const text = flat(r);
    expect(text).toContain('Connect to your monitor');
    // RE-PINNED by E46 QA defect 23 (A.2.4: "drive", never the retired "trip"). Was 'Trip routes: record where each drive went'.
    expect(text).toContain('Routes: record where each drive went');
    expect(text).not.toMatch(/\btrip\b/i);
    expect(text).toContain('Scan your battery label');
    expect(text).toContain('Battery alerts');
  });

  it('location: "Not asked yet" offers the prompt, "Always" needs nothing, Precise Location off sends to Settings', async () => {
    let r = await mount({ bluetooth: 'granted', location: 'undetermined', notifications: 'undetermined', camera: 'undetermined', precise: null });
    expect(row(r, 'location')).toMatchObject({ status: 'Not asked yet', button: 'Allow location' });
    expect(row(r, 'notifications')).toMatchObject({ status: 'Not asked yet', button: 'Allow notifications' });
    expect(row(r, 'camera')).toMatchObject({ status: 'Not asked yet', button: 'Allow camera' });
    expect(row(r, 'bluetooth')).toMatchObject({ status: 'Allowed', button: null });
    await act(async () => { tree!.unmount(); });
    r = await mount({ bluetooth: 'granted', location: 'always', notifications: 'granted', camera: 'granted', precise: true });
    expect(row(r, 'location')).toMatchObject({ status: 'Always', button: null });
    await act(async () => { tree!.unmount(); });
    r = await mount({ bluetooth: 'granted', location: 'always', notifications: 'granted', camera: 'granted', precise: false });
    expect(row(r, 'location')).toMatchObject({ status: 'Always', button: 'Open Settings' });
    expect(flat(r)).toContain('Precise Location is off');
  });

  it('every button calls enablePermission for its own permission, and the card reads again after', async () => {
    const r = await mount({ bluetooth: 'undetermined', location: 'undetermined', notifications: 'denied', camera: 'undetermined', precise: null });
    const before = read.mock.calls.length;
    for (const key of P.PERMISSION_ORDER) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { row(r, key).press(); });
      // eslint-disable-next-line no-await-in-loop
      await settle();
    }
    expect(enable.mock.calls.map((c) => c[0])).toEqual(['bluetooth', 'location', 'notifications', 'camera']);
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(before + 4);
  });

  it('"Turn on everything" runs enableAll and shows its line', async () => {
    enableAll.mockResolvedValue({ asked: [], inSettings: ['Bluetooth', 'Camera'], allOn: false, stillOff: [], alreadyOn: false });
    let r = await mount({ bluetooth: 'denied', location: 'always', notifications: 'granted', camera: 'denied', precise: true });
    const all = r.root.findAll((n) => n.props?.testID === 'permissions-enable-all' && typeof n.props?.onPress === 'function')[0];
    expect(all.props.label).toBe('Turn on everything');
    await act(async () => { all.props.onPress(); });
    await settle();
    expect(enableAll).toHaveBeenCalledTimes(1);
    expect(flat(r)).toContain('Switch these on in Settings › BatteryBuddy: Bluetooth, Camera.');
    await act(async () => { tree!.unmount(); });

    // Already on: it says so.
    enableAll.mockResolvedValue({ asked: [], inSettings: [], allOn: true, stillOff: [], alreadyOn: true });
    r = await mount({ bluetooth: 'granted', location: 'always', notifications: 'granted', camera: 'granted', precise: true });
    await act(async () => {
      r.root.findAll((n) => n.props?.testID === 'permissions-enable-all' && typeof n.props?.onPress === 'function')[0].props.onPress();
    });
    await settle();
    expect(flat(r)).toContain('Everything the app can check is already on.');
  });

  it('Background App Refresh is described, never given a status; "Open iOS Settings" opens Settings', async () => {
    const r = await mount({ bluetooth: 'granted', location: 'always', notifications: 'granted', camera: 'granted', precise: true });
    const text = flat(r);
    expect(text).toContain('Only in iOS Settings');
    expect(text).toContain('Background App Refresh: leave it on for BatteryBuddy.');
    expect(text).toContain('The app cannot read this switch, so it is not shown as on or off here.');
    expect(text).toContain('Location "Always" with Precise Location on');
    // No row, and no on/off word, for Background App Refresh.
    expect(r.root.findAll((n) => typeof n.props?.k === 'string' && /Background/.test(n.props.k))).toHaveLength(0);
    const open = r.root.findAll((n) => n.props?.testID === 'permissions-open-settings' && typeof n.props?.onPress === 'function')[0];
    expect(open.props.label).toBe('Open iOS Settings');
    await act(async () => { open.props.onPress(); });
    expect(P.openAppSettings).toHaveBeenCalledTimes(1);
  });

  it('notifications say plainly that the app does not send any yet', async () => {
    const r = await mount({ bluetooth: 'granted', location: 'always', notifications: 'undetermined', camera: 'granted', precise: true });
    expect(flat(r)).toContain('BatteryBuddy does not send notifications yet');
  });

  it('no button for Bluetooth the phone does not have', () => {
    expect(permissionAction('bluetooth', 'unavailable', null)).toBeNull();
    expect(permissionAction('location', 'unavailable', null)).toBe('Open Settings');
  });
});

describe('the Settings tab', () => {
  beforeEach(() => { resetFixture(); jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
  afterEach(() => { (Alert.alert as jest.Mock).mockRestore?.(); });

  it('has the Permissions card first, and the old Trip routes card is gone', async () => {
    read.mockResolvedValue({ bluetooth: 'undetermined', location: 'undetermined', notifications: 'undetermined', camera: 'undetermined', precise: null });
    const S = require('../src/app/(tabs)/settings').default;
    await act(async () => { tree = TestRenderer.create(<S />); });
    await settle();
    const text = flat(tree!);
    expect(text).toContain('Permissions');
    expect(text.indexOf('Permissions')).toBeLessThan(text.indexOf('Export data'));
    expect(tree!.root.findAll((n) => n.props?.title === 'Trip routes')).toHaveLength(0);   // its row is the Location row now
    expect(tree!.root.findAll((n) => n.props?.testID === 'permissions-card')).not.toHaveLength(0);
  });
});

describe('the scan screen', () => {
  it('camera refused: its button opens Settings through enablePermission, instead of a request iOS ignores', async () => {
    const Scan = require('../src/app/scan').default;
    await act(async () => { tree = TestRenderer.create(<Scan />); });
    await settle();
    const button = tree!.root.findAll((n) => n.props?.label === 'Open Settings to allow the camera' && typeof n.props?.onPress === 'function')[0];
    expect(button).toBeDefined();
    await act(async () => { button.props.onPress(); });
    await settle();
    expect(enable).toHaveBeenCalledWith('camera');
    expect(require('expo-camera').__get).toHaveBeenCalled();    // and the screen reads the camera again
  });
});
