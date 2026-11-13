/**
 * E41 (Chris, 2026-11-12): "you should just always be able to like open settings and enable like location services
 * ... when I click open settings, the location services just isn't there, so it can't log trips."
 *
 * iOS shows a permission's row under Settings › BatteryBuddy only after the app has asked for it once. These tests pin
 * lib/permissions, the one way the app turns a permission on:
 *   - the state machine: never asked -> the system prompt; refused -> Settings; location "While Using" -> the Always
 *     request (Settings only when iOS shows nothing); Bluetooth refused -> Settings; and READING never asks;
 *   - "Turn on everything": one prompt at a time in order (Bluetooth, location When In Use then Always,
 *     notifications, camera), Settings once at the end for what was refused before, and "already on" when it is;
 *   - the proactive ask: once there is a vehicle with a monitor, once per install, never on a brand-new install.
 */
import React from 'react';
import { AppState, Linking } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

/** Every prompt the phone showed, in order. */
const mockCalls: string[] = [];

type Status = { status: string; canAskAgain: boolean; ios?: { status: number } };
/** The phone's settings, per test, and what the person answers to each prompt. */
function mockFresh() {
  return {
    fg: 'undetermined' as string,
    bg: 'undetermined' as string,
    precise: 'full' as 'full' | 'reduced',
    services: true,
    answerFg: 'granted',
    answerBg: 'granted',
    /** iOS shows the Always prompt once; false = spent on an earlier launch, so the request returns at once. */
    bgPromptAvailable: true,
    notif: { status: 'undetermined', canAskAgain: true } as Status,
    answerNotif: 'granted',
    camera: { status: 'undetermined', canAskAgain: true } as Status,
    answerCamera: 'granted',
    /** iOS's Bluetooth authorization: 'notDetermined' prompts when the manager is made. */
    bt: 'notDetermined' as 'notDetermined' | 'allowed' | 'denied' | 'unsupported',
    answerBt: 'allowed' as 'allowed' | 'denied',
  };
}
const mockPhone = mockFresh();

/* AppState: the listeners the code registers, so a prompt can make the app inactive and then active again. */
const mockAppListeners = new Set<(s: string) => void>();
function mockEmitApp(s: string) { for (const l of [...mockAppListeners]) l(s); }
/** A system dialog on screen: inactive while it is up, the answer, then active. */
function mockDialog(what: string, answer: () => void) {
  mockCalls.push(what);
  mockEmitApp('inactive');
  answer();
  mockEmitApp('active');
}

function mockRequestFg() {
  if (mockPhone.fg === 'undetermined') mockDialog('location:when-in-use', () => { mockPhone.fg = mockPhone.answerFg; });
  return { status: mockPhone.fg };
}
function mockRequestBg() {
  if (mockPhone.bg === 'granted') return { status: 'granted' };
  // iOS shows nothing: no When In Use yet, or its one Always prompt is spent (expo resolves "denied" after 1.5 s).
  if (mockPhone.fg !== 'granted' || !mockPhone.bgPromptAvailable) return { status: 'denied' };
  mockDialog('location:always', () => { mockPhone.bg = mockPhone.answerBg; mockPhone.bgPromptAvailable = false; });
  return { status: mockPhone.bg === 'granted' ? 'granted' : 'denied' };
}
function mockSimpleRequest(key: 'notif' | 'camera', what: string, answer: string) {
  if (mockPhone[key].status === 'undetermined') {
    mockDialog(what, () => { mockPhone[key] = { status: answer, canAskAgain: answer === 'granted' }; });
  }
  return { ...mockPhone[key], granted: mockPhone[key].status === 'granted' };
}

/* The shared BleManager: made only by bleManager(), which is what asks iOS. */
const mockBle = { manager: null as any, listeners: new Set<(s: string) => void>() };
function mockBtState(): string {
  return { notDetermined: 'Unknown', allowed: 'PoweredOn', denied: 'Unauthorized', unsupported: 'Unsupported' }[mockPhone.bt];
}
function mockMakeManager() {
  if (mockBle.manager) return mockBle.manager;
  mockBle.manager = {
    onStateChange: (cb: (s: string) => void, emit?: boolean) => {
      mockBle.listeners.add(cb);
      if (emit) void Promise.resolve().then(() => cb(mockBtState()));
      return { remove: () => { mockBle.listeners.delete(cb); } };
    },
    state: async () => mockBtState(),
  };
  if (mockPhone.bt === 'notDetermined') {
    // iOS's Bluetooth prompt: the app goes inactive now; the answer arrives a moment later.
    mockCalls.push('bluetooth');
    mockEmitApp('inactive');
    setTimeout(() => {
      mockPhone.bt = mockPhone.answerBt;
      for (const l of [...mockBle.listeners]) l(mockBtState());
      mockEmitApp('active');
    }, 5);
  }
  return mockBle.manager;
}

jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: jest.fn(async () => ({
    status: mockPhone.fg, canAskAgain: mockPhone.fg !== 'denied', ios: { accuracy: mockPhone.precise, scope: 'none' },
  })),
  // expo reads When In Use without a request in this process as "undetermined" for background.
  getBackgroundPermissionsAsync: jest.fn(async () => ({
    status: mockPhone.bg === 'granted' ? 'granted' : mockPhone.fg === 'granted' ? 'undetermined' : mockPhone.bg,
  })),
  requestForegroundPermissionsAsync: jest.fn(async () => mockRequestFg()),
  requestBackgroundPermissionsAsync: jest.fn(async () => mockRequestBg()),
  hasServicesEnabledAsync: jest.fn(async () => mockPhone.services),
}));
jest.mock('expo-notifications/build/NotificationPermissions', () => ({
  getPermissionsAsync: jest.fn(async () => ({ ...mockPhone.notif })),
  requestPermissionsAsync: jest.fn(async () => mockSimpleRequest('notif', 'notifications', mockPhone.answerNotif)),
}));
jest.mock('expo-camera', () => ({
  Camera: {
    getCameraPermissionsAsync: jest.fn(async () => ({ ...mockPhone.camera })),
    requestCameraPermissionsAsync: jest.fn(async () => mockSimpleRequest('camera', 'camera', mockPhone.answerCamera)),
  },
}));
jest.mock('../src/device/bleTransport', () => ({
  bleManager: jest.fn(() => mockMakeManager()),
  bleManagerIfCreated: jest.fn(() => mockBle.manager),
}));
jest.mock('../src/state/store', () => {
  const { create } = require('zustand');
  return { useApp: create(() => ({ fleet: [] as unknown[] })) };
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as Notifs from 'expo-notifications/build/NotificationPermissions';
import { Camera } from 'expo-camera';
import * as Ble from '../src/device/bleTransport';
import {
  BT_ASKED_KEY, PROACTIVE_KEYS, askOnceThereIsAReason, enableAll, enableAllSummary, enablePermission, fleetHasMonitor,
  readAllPermissions, readPermission,
} from '../src/lib/permissions';
import { useAskOnceThereIsAReason } from '../src/lib/useAskOnceThereIsAReason';
import { useApp } from '../src/state/store';

const openSettings = Linking.openSettings as jest.Mock;
const phone = mockPhone;
const calls = mockCalls;
const emitApp = mockEmitApp;

beforeEach(async () => {
  Object.assign(mockPhone, mockFresh());
  mockCalls.length = 0;
  mockAppListeners.clear();
  mockBle.manager = null;
  mockBle.listeners.clear();
  await AsyncStorage.clear();
  jest.clearAllMocks();
  (AppState.addEventListener as jest.Mock).mockImplementation((_type: string, cb: (s: string) => void) => {
    mockAppListeners.add(cb);
    return { remove: () => { mockAppListeners.delete(cb); } };
  });
  (AppState as any).currentState = 'active';
});

/* ------------------------------ reading ---------------------------------- */

describe('reading never asks', () => {
  it('Bluetooth never made on this install reads "not asked yet" without making the manager', async () => {
    expect(await readPermission('bluetooth')).toBe('undetermined');
    expect(Ble.bleManager).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('every permission reads, and none of the reads prompts or opens Settings', async () => {
    phone.fg = 'granted'; phone.bg = 'undetermined'; phone.precise = 'reduced';
    phone.notif = { status: 'denied', canAskAgain: false };
    phone.camera = { status: 'granted', canAskAgain: true };
    expect(await readAllPermissions()).toEqual({
      bluetooth: 'undetermined', location: 'while-using', notifications: 'denied', camera: 'granted', precise: false,
    });
    expect(calls).toEqual([]);
    expect(openSettings).not.toHaveBeenCalled();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it('a refusal with Location Services off for the whole phone reads as that, not as this app\'s switch', async () => {
    phone.fg = 'denied'; phone.services = false;
    expect(await readPermission('location')).toBe('unavailable');
  });

  it('a manager made earlier in this process is read, and its state named', async () => {
    phone.bt = 'denied';
    mockMakeManager();
    expect(await readPermission('bluetooth')).toBe('denied');
    phone.bt = 'unsupported';
    mockBle.manager = null;
    mockMakeManager();
    expect(await readPermission('bluetooth')).toBe('unavailable');
  });
});

/* ---------------------------- the state machine --------------------------- */

describe('enablePermission: location', () => {
  it('never asked (the E41 bug): the When-In-Use prompt, then Always - and NOT Settings', async () => {
    expect(await enablePermission('location')).toBe('always');
    expect(calls).toEqual(['location:when-in-use', 'location:always']);
    expect(openSettings).not.toHaveBeenCalled();
  });

  it('refused (iOS will not ask again): Settings, and no request', async () => {
    phone.fg = 'denied';
    expect(await enablePermission('location')).toBe('denied');
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it('Location Services off for the whole phone: Settings', async () => {
    phone.fg = 'denied'; phone.services = false;
    expect(await enablePermission('location')).toBe('unavailable');
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('"While Using": the Always request, and no Settings when the person said yes to it', async () => {
    phone.fg = 'granted';
    expect(await enablePermission('location')).toBe('always');
    expect(calls).toEqual(['location:always']);
    expect(openSettings).not.toHaveBeenCalled();
  });

  it('"While Using" and iOS shows nothing (its one Always prompt is spent): Settings', async () => {
    phone.fg = 'granted'; phone.bgPromptAvailable = false;
    expect(await enablePermission('location')).toBe('while-using');
    expect(Location.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('"While Using" and the person answers "Keep Only While Using": that is their answer, no Settings', async () => {
    phone.fg = 'granted'; phone.answerBg = 'denied';
    expect(await enablePermission('location')).toBe('while-using');
    expect(calls).toEqual(['location:always']);
    expect(openSettings).not.toHaveBeenCalled();
  });

  it('Always with Precise Location off: Settings, where the switch is', async () => {
    phone.fg = 'granted'; phone.bg = 'granted'; phone.precise = 'reduced';
    await enablePermission('location');
    expect(openSettings).toHaveBeenCalledTimes(1);
    phone.precise = 'full';
    openSettings.mockClear();
    expect(await enablePermission('location')).toBe('always');
    expect(openSettings).not.toHaveBeenCalled();
  });
});

describe('enablePermission: Bluetooth', () => {
  it('never asked: makes the manager (iOS\'s prompt), remembers it, and does not open Settings', async () => {
    expect(await enablePermission('bluetooth')).toBe('granted');
    expect(calls).toEqual(['bluetooth']);
    expect(Ble.bleManager).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(BT_ASKED_KEY)).not.toBeNull();
    expect(openSettings).not.toHaveBeenCalled();
  });

  it('unauthorized: Settings', async () => {
    phone.bt = 'denied';
    mockMakeManager();
    expect(await enablePermission('bluetooth')).toBe('denied');
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('refused on a launch this install did not record: no prompt appears, so Settings', async () => {
    phone.bt = 'denied';
    expect(await enablePermission('bluetooth')).toBe('denied');
    expect(calls).toEqual([]);              // iOS showed nothing
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('refused in the prompt just now: that is the answer, no Settings', async () => {
    phone.answerBt = 'denied';
    expect(await enablePermission('bluetooth')).toBe('denied');
    expect(calls).toEqual(['bluetooth']);
    expect(openSettings).not.toHaveBeenCalled();
  });
});

describe('enablePermission: notifications and the camera', () => {
  it('never asked: the prompt; refused: Settings', async () => {
    expect(await enablePermission('notifications')).toBe('granted');
    expect(await enablePermission('camera')).toBe('granted');
    expect(calls).toEqual(['notifications', 'camera']);
    expect(openSettings).not.toHaveBeenCalled();

    calls.length = 0;
    phone.notif = { status: 'denied', canAskAgain: false };
    phone.camera = { status: 'denied', canAskAgain: false };
    expect(await enablePermission('notifications')).toBe('denied');
    expect(await enablePermission('camera')).toBe('denied');
    expect(calls).toEqual([]);
    expect(openSettings).toHaveBeenCalledTimes(2);
  });

  it('notifications allowed quietly (iOS provisional) read as allowed', async () => {
    phone.notif = { status: 'undetermined', canAskAgain: true, ios: { status: 3 } } as any;
    expect(await readPermission('notifications')).toBe('granted');
  });
});

/* --------------------------- Turn on everything --------------------------- */

describe('enableAll: "Turn on everything"', () => {
  it('asks for each undecided one, one at a time, in order: Bluetooth, location When In Use then Always, notifications, camera', async () => {
    const r = await enableAll();
    expect(calls).toEqual(['bluetooth', 'location:when-in-use', 'location:always', 'notifications', 'camera']);
    expect(r.asked).toEqual(['bluetooth', 'location', 'notifications', 'camera']);
    expect(openSettings).not.toHaveBeenCalled();
    expect(r.allOn).toBe(true);
    expect(enableAllSummary(r)).toBe('Everything the app can check is on now.');
  });

  it('what was refused before ends in ONE trip to Settings, with a line naming what to switch on', async () => {
    phone.bt = 'denied';
    mockMakeManager();
    phone.camera = { status: 'denied', canAskAgain: false };
    const r = await enableAll();
    // The undecided ones are still asked first.
    expect(calls).toEqual(['location:when-in-use', 'location:always', 'notifications']);
    expect(r.inSettings).toEqual(['Bluetooth', 'Camera']);
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(enableAllSummary(r)).toBe('Switch these on in Settings › BatteryBuddy: Bluetooth, Camera.');
  });

  it('location "While Using" whose Always prompt iOS no longer shows, and Precise Location off, go to the Settings list', async () => {
    phone.fg = 'granted'; phone.bgPromptAvailable = false; phone.precise = 'reduced';
    phone.bt = 'allowed'; mockMakeManager();
    phone.notif = { status: 'granted', canAskAgain: true };
    phone.camera = { status: 'granted', canAskAgain: true };
    const r = await enableAll();
    expect(r.inSettings).toEqual(['Location: Always', 'Precise Location']);
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('a "Don\'t Allow" given in this walk is an answer: no Settings, and the line says what is still off', async () => {
    phone.answerNotif = 'denied';
    const r = await enableAll();
    expect(openSettings).not.toHaveBeenCalled();
    expect(r.inSettings).toEqual([]);
    expect(enableAllSummary(r)).toBe('Still not on: Notifications (Off).');
  });

  it('everything already on: no prompt, no Settings, and it says so', async () => {
    phone.fg = 'granted'; phone.bg = 'granted';
    phone.bt = 'allowed'; mockMakeManager();
    phone.notif = { status: 'granted', canAskAgain: true };
    phone.camera = { status: 'granted', canAskAgain: true };
    const r = await enableAll();
    expect(calls).toEqual([]);
    expect(openSettings).not.toHaveBeenCalled();
    expect(r.alreadyOn).toBe(true);
    expect(enableAllSummary(r)).toBe('Everything the app can check is already on.');
  });
});

/* --------------------------- the proactive ask ---------------------------- */

const vehicle = (device: { transport: string; replaced_at: number | null } | null, deleted_at: number | null = null) =>
  ({ vehicle: { deleted_at }, device });
const REAL = vehicle({ transport: 'ble', replaced_at: null });

describe('asking once there is a reason', () => {
  it('a monitor is a real, current board on a live vehicle - with or without this phone\'s peripheral id', () => {
    expect(fleetHasMonitor([])).toBe(false);
    expect(fleetHasMonitor([vehicle(null)])).toBe(false);                                  // a car with no board
    expect(fleetHasMonitor([vehicle({ transport: 'sim', replaced_at: null })])).toBe(false);
    expect(fleetHasMonitor([vehicle({ transport: 'ble', replaced_at: 1_700_000_000 })])).toBe(false);
    expect(fleetHasMonitor([vehicle({ transport: 'ble', replaced_at: null }, 1_700_000_000)])).toBe(false);
    expect(fleetHasMonitor([vehicle(null), REAL])).toBe(true);
  });

  it('fires once with a monitor: Bluetooth, then location When In Use then Always', async () => {
    expect(await askOnceThereIsAReason(true)).toEqual(['bluetooth', 'location']);
    expect(calls).toEqual(['bluetooth', 'location:when-in-use', 'location:always']);
    expect(openSettings).not.toHaveBeenCalled();
  });

  it('never fires twice, even after a refusal and a relaunch', async () => {
    phone.answerBt = 'denied'; phone.answerFg = 'denied';
    await askOnceThereIsAReason(true);
    expect(calls).toEqual(['bluetooth', 'location:when-in-use']);
    calls.length = 0;
    // A new process: no manager, the stored markers survive. iOS would now let location be asked again ("Allow
    // Once" lapsed): the marker is what stops a nag.
    mockBle.manager = null;
    phone.fg = 'undetermined';
    expect(await askOnceThereIsAReason(true)).toEqual([]);
    expect(calls).toEqual([]);
    expect(openSettings).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(PROACTIVE_KEYS.location)).not.toBeNull();
  });

  it('never fires with no monitor (a brand-new install)', async () => {
    expect(await askOnceThereIsAReason(false)).toEqual([]);
    expect(calls).toEqual([]);
    expect(Ble.bleManager).not.toHaveBeenCalled();
  });

  it('never fires with the app in the background (a geofence relaunch cannot show a prompt)', async () => {
    (AppState as any).currentState = 'background';
    expect(await askOnceThereIsAReason(true)).toEqual([]);
    expect(calls).toEqual([]);
    expect(await AsyncStorage.getItem(PROACTIVE_KEYS.bluetooth)).toBeNull();
  });

  it('asks nothing iOS has already decided', async () => {
    phone.fg = 'granted'; phone.bg = 'granted';
    phone.bt = 'allowed'; mockMakeManager();
    expect(await askOnceThereIsAReason(true)).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('useAskOnceThereIsAReason (the root layout)', () => {
  function Probe({ enabled }: { enabled: boolean }) {
    useAskOnceThereIsAReason(enabled);
    return null;
  }
  /** Long enough for the Bluetooth prompt's answer (5 ms) and the prompts after it. */
  async function settle() {
    for (let i = 0; i < 6; i++) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
  }

  it('no vehicles: never asks, on start or on resume', async () => {
    (useApp as any).setState({ fleet: [] });
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Probe enabled />); });
    await settle();
    await act(async () => { emitApp('active'); });
    await settle();
    expect(calls).toEqual([]);
    await act(async () => { tree.unmount(); });
  });

  it('a monitor arrives (a cloud pull on a new phone): asks then, once; a resume does not ask again', async () => {
    (useApp as any).setState({ fleet: [] });
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Probe enabled />); });
    await settle();
    expect(calls).toEqual([]);
    await act(async () => { (useApp as any).setState({ fleet: [REAL] }); });
    await settle();
    expect(calls).toEqual(['bluetooth', 'location:when-in-use', 'location:always']);
    await act(async () => { emitApp('active'); });
    await settle();
    expect(calls).toEqual(['bluetooth', 'location:when-in-use', 'location:always']);
    await act(async () => { tree.unmount(); });
  });

  it('behind the login screen (not enabled): never asks', async () => {
    (useApp as any).setState({ fleet: [REAL] });
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(<Probe enabled={false} />); });
    await settle();
    expect(calls).toEqual([]);
    await act(async () => { tree.unmount(); });
  });
});

it('the mocks are the modules the helper calls', () => {
  // Guards against a mock path that silently stopped matching (the tests above would then read 'unknown').
  expect(jest.isMockFunction(Notifs.getPermissionsAsync)).toBe(true);
  expect(jest.isMockFunction(Camera.getCameraPermissionsAsync)).toBe(true);
});
