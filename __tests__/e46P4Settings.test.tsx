/**
 * E46 P4 (spec A.8.8, C.6; copy rows 40-43): Settings.
 *
 * Pins: the section order (Permissions, Account, Sync, Data, About, Advanced); a linked account's "Account ›" row
 * pushes /account; the Sync text follows account.kind, and the anonymous and signed-out texts never say "backed up to
 * your account"; Permissions collapse to one row ONLY when everything they need is on, and "Turn on everything" still
 * works from the opened card; About's version rows stay in their order with the 7-tap unlock working; Technical info
 * and Advanced are closed by default and hold the device contract, the ADC sentence and Problems & events.
 */
import React from 'react';
import { Alert } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(60_000);

const account: { current: any } = { current: { kind: 'linked', userId: 'u', email: 'a@b.c' } };
const cloud = { ready: true };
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
  return { __router: router, useRouter: () => router, useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]) };
});
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({ supabase: () => null, isCloudConfigured: () => cloud.ready, signOutCloud: async () => {} }));
jest.mock('../src/lib/sync', () => ({ syncToCloud: jest.fn(), isTransportFailure: () => false }));
jest.mock('../src/lib/account', () => ({ accountState: async () => account.current }));
jest.mock('../src/lib/export', () => ({ exportCsv: jest.fn(async () => null) }));
jest.mock('expo-updates', () => ({ isEmbeddedLaunch: true, updateId: null, createdAt: null }));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));

import * as P from '../src/lib/permissions';
import { resetDevMode } from '../src/state/devMode';
import { permissionsAllOn, PERMISSIONS_ON_TEXT } from '../src/ui/PermissionsCard';
import { resetFixture } from '../test-utils/storeFixture';
import { openVehicleDisclosures, vehicleToggle } from '../test-utils/vehicleDisclosures';

const read = P.readAllPermissions as jest.Mock;
const enableAll = P.enableAll as jest.Mock;
const ALL_ON: P.PermissionSnapshot = { bluetooth: 'granted', location: 'always', notifications: 'undetermined', camera: 'granted', precise: true };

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
async function mount(snap: P.PermissionSnapshot = ALL_ON): Promise<ReactTestRenderer> {
  read.mockResolvedValue(snap);
  const S = require('../src/app/(tabs)/settings').default;
  await act(async () => { tree = TestRenderer.create(<S />); });
  await settle();
  return tree!;
}

beforeAll(() => { require('../src/app/(tabs)/settings'); }, 60_000);
beforeEach(() => {
  resetFixture();
  resetDevMode();
  jest.clearAllMocks();
  account.current = { kind: 'linked', userId: 'u', email: 'a@b.c' };
  cloud.ready = true;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); }
  jest.restoreAllMocks();
});

describe('Settings: order and the account', () => {
  it('sections in the spec order: Permissions, Account, Sync, Data, About, Advanced', async () => {
    const r = await mount();
    await openVehicleDisclosures(r);
    const text = flat(r);
    const at = ['Permissions', 'Account', 'Sync', 'Data', 'About', 'Problems & events'].map((s) => text.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).not.toContain('Cloud sync');
    expect(text).not.toContain('Last mirrored');
  });

  it('linked: "Signed in as", the row-41 sentence, and an "Account ›" row that pushes /account', async () => {
    const r = await mount();
    const text = flat(r);
    expect(text).toContain('Signed in as');
    expect(text).toContain('Sign in on any phone or iPad to see the same vehicles.');
    expect(text).not.toContain('recoverable on any device you sign in from');
    const link = r.root.findAll((n) => n.props?.testID === 'settings-account-link' && typeof n.props?.onPress === 'function'
      && n.props?.label === 'Account')[0];
    expect(link).toBeDefined();
    expect(link.props.chevron).toBe(true);
    await act(async () => { link.props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith('/account');
  });
});

describe('Settings: the Sync text follows the account', () => {
  const cases: [string, any, string][] = [
    ['linked', { kind: 'linked', userId: 'u', email: 'a@b.c' }, 'Your vehicles and history are backed up to your account automatically.'],
    ['anonymous', { kind: 'anonymous', userId: 'u' }, 'Backed up, but only this install can read the backup until you add an email (Account, above).'],
    ['signed out', { kind: 'signed-out' }, 'Not backed up while you are signed out.'],
    ['not configured (no account state)', { kind: 'no-cloud' }, 'Mirrors your vehicles, batteries, crank history, waveforms, resting-voltage readings and the last 30 days of minute-by-minute log.'],
  ];
  it.each(cases)('%s', async (kind, state, words) => {
    account.current = state;
    const r = await mount();
    const sync = flat(r).split('Sync ')[1] ?? '';
    const node = r.root.findAll((n) => n.props?.testID === 'settings-sync-text')[0];
    expect(textOf(node.children as any)).toContain(words);
    if (kind === 'anonymous' || kind === 'signed out') {
      // ⚠️ NEVER A BACKUP THEY DO NOT HAVE.
      expect(flat(r)).not.toMatch(/backed up to your account/i);
      expect(sync).not.toMatch(/backed up to your account/i);
    }
    // Sync now and its result words are unchanged (settingsSyncNow pins the results).
    expect(r.root.findAll((n) => n.props?.label === 'Sync now' && typeof n.props?.onPress === 'function')).toHaveLength(1);
  });

  it('a build without cloud config keeps its developer text and has no Sync now', async () => {
    cloud.ready = false;
    account.current = { kind: 'no-cloud' };
    const r = await mount();
    expect(flat(r)).toContain('Not configured');
    expect(flat(r)).toContain('Nothing is uploaded until you do.');
    expect(r.root.findAll((n) => n.props?.label === 'Sync now')).toHaveLength(0);
  });

  it('"Last synced" (was "Last mirrored") once a sync has run', async () => {
    require('../test-utils/storeFixture').fixtureStore.setState({ cloudSyncedAt: Date.UTC(2026, 11, 2, 18, 6) });
    const r = await mount();
    const kv = r.root.findAll((n) => n.props?.k === 'Last synced')[0];
    expect(kv).toBeDefined();
    expect(kv.props.v).toMatch(/^Dec 2, \d{1,2}:06\s?[AP]M$/);
  });
});

describe('Settings: Permissions collapse only when nothing needs attention', () => {
  it('permissionsAllOn: Bluetooth, Location Always with Precise not off, and Camera', () => {
    expect(permissionsAllOn(ALL_ON)).toBe(true);
    expect(permissionsAllOn({ ...ALL_ON, precise: null })).toBe(true);
    expect(permissionsAllOn(null)).toBe(false);
    expect(permissionsAllOn({ ...ALL_ON, bluetooth: 'denied' })).toBe(false);
    expect(permissionsAllOn({ ...ALL_ON, bluetooth: 'unavailable' })).toBe(false);
    expect(permissionsAllOn({ ...ALL_ON, location: 'while-using' })).toBe(false);
    expect(permissionsAllOn({ ...ALL_ON, location: 'denied' })).toBe(false);
    expect(permissionsAllOn({ ...ALL_ON, precise: false })).toBe(false);
    expect(permissionsAllOn({ ...ALL_ON, camera: 'undetermined' })).toBe(false);
  });

  it('everything on: one row and Review; Review opens the whole card, where "Turn on everything" still works', async () => {
    enableAll.mockResolvedValue({ asked: [], inSettings: [], allOn: true, stillOff: [], alreadyOn: true });
    const r = await mount(ALL_ON);
    expect(flat(r)).toContain(PERMISSIONS_ON_TEXT);
    expect(r.root.findAll((n) => n.props?.testID === 'permissions-card')).toHaveLength(0);
    const toggle = vehicleToggle(r, 'settings-permissions-toggle');
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    await act(async () => { toggle.props.onPress(); });
    expect(r.root.findAll((n) => n.props?.testID === 'permissions-card')).not.toHaveLength(0);
    const all = r.root.findAll((n) => n.props?.testID === 'permissions-enable-all' && typeof n.props?.onPress === 'function')[0];
    expect(all.props.label).toBe('Turn on everything');
    await act(async () => { all.props.onPress(); });
    await settle();
    expect(enableAll).toHaveBeenCalledTimes(1);
    expect(flat(r)).toContain('Everything the app can check is already on.');
  });

  it.each([
    ['Bluetooth refused', { ...ALL_ON, bluetooth: 'denied' }],
    ['Location "While Using"', { ...ALL_ON, location: 'while-using' }],
    ['Precise Location off', { ...ALL_ON, precise: false }],
    ['camera never asked', { ...ALL_ON, camera: 'undetermined' }],
  ] as [string, P.PermissionSnapshot][])('%s: the whole card, open, with no collapsed row', async (_n, snap) => {
    const r = await mount(snap);
    expect(r.root.findAll((n) => n.props?.testID === 'permissions-card')).not.toHaveLength(0);
    expect(r.root.findAll((n) => n.props?.testID === 'settings-permissions-toggle')).toHaveLength(0);
    expect(flat(r)).not.toContain(PERMISSIONS_ON_TEXT);
    expect(flat(r)).toContain('Turn on everything');
  });

  it('the permission values are coloured with the *Text tokens, never the green / amber fills (spec A.4.2)', async () => {
    const { lightTheme } = require('../src/ui/theme');
    const r = await mount({ ...ALL_ON, location: 'while-using' });
    const value = (title: string) => r.root.findAll((n) => n.props?.k === title && n.props?.v != null)[0];
    expect(value('Bluetooth').props.color).toBe(lightTheme.goodText);
    expect(value('Camera').props.color).toBe(lightTheme.goodText);
    expect(value('Location').props.color).toBe(lightTheme.watchText);
    for (const k of ['Bluetooth', 'Camera', 'Location']) expect([lightTheme.good, lightTheme.watch]).not.toContain(value(k).props.color);
  });

  it('the collapsed row says "allowed", not "on": a granted Bluetooth may have its radio switched off', () => {
    expect(PERMISSIONS_ON_TEXT).toBe('Bluetooth, Location and Camera are allowed');
    expect(P.accessLabel('bluetooth', 'granted')).toBe('Allowed');
  });

  it('not read yet: the whole card (it never claims "on" before it knows)', async () => {
    read.mockImplementation(() => new Promise(() => {}));
    const S = require('../src/app/(tabs)/settings').default;
    await act(async () => { tree = TestRenderer.create(<S />); });
    await settle();
    expect(tree!.root.findAll((n) => n.props?.testID === 'permissions-card')).not.toHaveLength(0);
    expect(flat(tree!)).not.toContain(PERMISSIONS_ON_TEXT);
  });
});

describe('Settings: About, Technical info, Advanced', () => {
  it('the version rows in their order; the plain paragraph at Glance; the hardware sentence and contract under Technical info', async () => {
    const r = await mount();
    let text = flat(r);
    // Spec A.8.8 item 6: the update id ("built in (no OTA yet)") and Update published are under Technical info.
    const order = ['App version', 'TestFlight build', 'Vehicles tracked'].map((k) => text.indexOf(k));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(r.root.findAll((n) => n.props?.k === 'Update')).toHaveLength(0);
    expect(text).not.toContain('no OTA yet');
    expect(text).not.toMatch(/\bOTA\b/);
    expect(text).toContain('BatteryBuddy measures your battery\'s voltage and current at the same instant, with its temperature, and estimates how charged and how healthy it is, and how sure it is of each.');
    expect(text).not.toContain('simultaneous-sampling ADC');
    expect(text).not.toContain('Device contract');
    expect(text).not.toContain('Problems & events');
    expect(vehicleToggle(r, 'settings-techinfo-toggle').props.accessibilityState).toEqual({ expanded: false });
    expect(vehicleToggle(r, 'settings-advanced-toggle').props.accessibilityState).toEqual({ expanded: false });
    // ⚠️ THE CRASH SCREEN NAMES THIS PATH (P5's row 56, e46P5Shell): "Settings › Advanced › Problems & events". So the
    // row must be INSIDE Advanced: that toggle alone reveals it, and closing it takes it away again.
    const has = (s: string) => flat(r).includes(s);
    await act(async () => { vehicleToggle(r, 'settings-advanced-toggle').props.onPress(); });
    expect(vehicleToggle(r, 'settings-advanced-toggle').props.accessibilityState).toEqual({ expanded: true });
    expect(vehicleToggle(r, 'settings-techinfo-toggle').props.accessibilityState).toEqual({ expanded: false });
    expect(has('Problems & events')).toBe(true);
    const advanced = r.root.findAll((n) => n.props?.testID === 'settings-advanced-toggle' && n.props?.title === 'Advanced' && n.props?.onToggle != null)[0];
    expect(advanced.findAll((n) => n.props?.label === 'Open problems & events' && typeof n.props?.onPress === 'function')).toHaveLength(1);
    await act(async () => { vehicleToggle(r, 'settings-advanced-toggle').props.onPress(); });
    expect(has('Problems & events')).toBe(false);
    expect(require('fs').readFileSync(require('path').join(__dirname, '../src/app/_layout.tsx'), 'utf8'))
      .toContain('Settings › Advanced › Problems &amp; events');
    await openVehicleDisclosures(r);
    text = flat(r);
    expect(text).toContain('Device contract');
    expect(text).toContain('captured by an ESP32 with a 24-bit simultaneous-sampling ADC.');
    // The update row, unedited, inside Technical info, above Device contract.
    const upd = r.root.findAll((n) => n.props?.k === 'Update')[0];
    expect(upd.props.v).toBe('built in (no OTA yet)');
    expect(text.indexOf('no OTA yet')).toBeGreaterThan(text.indexOf('Technical info'));
    expect(text.indexOf('no OTA yet')).toBeLessThan(text.indexOf('Device contract'));
    expect(text).toContain('Problems & events');
    expect(r.root.findAll((n) => n.props?.label === 'Open problems & events' && typeof n.props?.onPress === 'function')).toHaveLength(1);
    // How BatteryBuddy measures (spec C.6), from Advanced.
    const how = r.root.findAll((n) => n.props?.testID === 'settings-how-link' && n.props?.label === 'How BatteryBuddy measures'
      && typeof n.props?.onPress === 'function')[0];
    await act(async () => { how.props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith('/how');
  });

  it('seven taps on the app version unlock Developer Mode', async () => {
    const r = await mount();
    expect(flat(r)).not.toContain('Developer Mode');
    const v = r.root.findAll((n) => n.props?.testID === 'settings-app-version' && typeof n.props?.onPress === 'function')[0];
    for (let i = 0; i < 7; i++) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { v.props.onPress(); });
    }
    expect(Alert.alert).toHaveBeenCalledWith('Developer Mode unlocked', expect.any(String));
    expect(flat(r)).toContain('Developer Mode');
    expect(flat(r)).toContain('Pair a board for bench calibration');
  });

  it('the data caption is row 40, and the false "lives on this phone" sentence is gone', async () => {
    const r = await mount();
    const text = flat(r);
    expect(text).toContain('Export makes a copy you can share or keep.');
    expect(text).not.toContain('Nothing leaves it unless you turn on cloud sync below');
  });
});
