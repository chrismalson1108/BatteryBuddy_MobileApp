/**
 * E46 P6 (spec A.8.12, copy rows 57-58, C.8): Diagnostics, rendered.
 *   - "Reboot device" asks first, and nothing is sent without the destructive press;
 *   - the phase pill says "Connected" for `ready` and keeps every other phase's own name;
 *   - the research forms (setup changes, reference temperatures) sit under a CLOSED "Research tools" row whose
 *     testID matches IS_TOGGLE, so the screen tests open it (screensDiag.smoke reads them that way);
 *   - a setup change still open is bad news, and the closed row says so.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(60_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null,
  isCloudConfigured: () => false,
  signOutCloud: async () => {},
}));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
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

import { Alert, StyleSheet } from 'react-native';
import * as DB from '../src/db';
import { Command } from '../src/device/contract';
import { Pill } from '../src/ui/components';
import { lightTheme } from '../src/ui/theme';
import type { DqAnnotation } from '../src/domain/dataQuality';
import { FIX, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}

async function settle() {
  for (let i = 0; i < 10; i++) {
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
/** Rendered COLLAPSED: nothing is opened here, so the closed default is what these tests read. */
async function render(): Promise<{ tree: ReactTestRenderer; text: () => string }> {
  await unmountAll();
  const Screen = require('../src/app/diagnostics').default;
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(<Screen />); });
  mounted.add(tree!);
  await settle();
  return { tree: tree!, text: () => textOf(tree!.toJSON()).replace(/\s+/g, ' ') };
}

const has = (tree: ReactTestRenderer, testID: string) => tree.root.findAll((n) => n.props?.testID === testID).length > 0;
const researchToggle = (tree: ReactTestRenderer) =>
  tree.root.findAll((n) => n.props?.testID === 'diagnostics-research-toggle' && typeof n.props?.onPress === 'function'
    && n.props?.accessibilityState != null)[0];
const sendCommand = () => fixtureStore.getState().sendCommand as jest.Mock;

type AlertButton = { text: string; style?: string; onPress?: () => void | Promise<void> };

beforeAll(async () => {
  require('../src/app/diagnostics');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  resetFixture();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await unmountAll();
  jest.clearAllTimers();
  alertSpy.mockRestore();
});
afterAll(() => { jest.useRealTimers(); });

describe('Reboot asks first (spec A.8.12, copy row 58)', () => {
  const pressReboot = async (tree: ReactTestRenderer) => {
    const b = tree.root.findAll((n) => n.props?.label === 'Reboot device' && typeof n.props?.onPress === 'function')[0];
    expect(b).toBeDefined();
    await act(async () => { await b.props.onPress(); });
    await settle();
  };
  const rebootSent = () => sendCommand().mock.calls.filter((c) => c[0] === Command.Reboot).length;

  test('the press opens the confirmation and sends nothing', async () => {
    const { tree } = await render();
    await pressReboot(tree);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = alertSpy.mock.calls[0] as [string, string, AlertButton[]];
    expect(title).toBe('Restart the monitor?');
    expect(body).toBe('It drops the connection for about 15 seconds.');
    expect(buttons.map((b) => [b.text, b.style])).toEqual([['Cancel', 'cancel'], ['Restart', 'destructive']]);
    expect(rebootSent()).toBe(0);
    expect(sendCommand()).not.toHaveBeenCalled();
  });

  test('Cancel sends nothing', async () => {
    const { tree } = await render();
    await pressReboot(tree);
    const cancel = (alertSpy.mock.calls[0][2] as AlertButton[]).find((b) => b.text === 'Cancel')!;
    await act(async () => { await cancel.onPress?.(); });
    await settle();
    expect(rebootSent()).toBe(0);
  });

  test('dismissing the dialog without a choice sends nothing', async () => {
    const { tree } = await render();
    await pressReboot(tree);
    // The dialog is not dismissable from outside (Android back or a tap outside): no `cancelable: true`. And if it
    // ever is, its onDismiss must not send the reboot.
    const opts = alertSpy.mock.calls[0][3] as { cancelable?: boolean; onDismiss?: () => void } | undefined;
    expect(opts?.cancelable).not.toBe(true);
    if (opts?.onDismiss) await act(async () => { opts.onDismiss!(); });
    await settle();
    expect(rebootSent()).toBe(0);
  });

  test('only the destructive Restart sends the reboot, once', async () => {
    const { tree } = await render();
    await pressReboot(tree);
    const restart = (alertSpy.mock.calls[0][2] as AlertButton[]).find((b) => b.text === 'Restart')!;
    expect(restart.style).toBe('destructive');
    await act(async () => { await restart.onPress!(); });
    await settle();
    expect(rebootSent()).toBe(1);
    expect(sendCommand()).toHaveBeenCalledWith(Command.Reboot);
  });
});

describe('the phase pill (copy row 57)', () => {
  const pills = (tree: ReactTestRenderer) => tree.root.findAllByType(Pill).map((p) => p.props.label as string);

  test('"Connected" for ready, never the raw word', async () => {
    const { tree } = await render();
    expect(pills(tree)).toContain('Connected');
    expect(pills(tree)).not.toContain('ready');
  });

  test('any other phase keeps its own name (nothing else is renamed into "Connected")', async () => {
    fixtureStore.setState({ connection: { phase: 'connecting' } });
    const { tree } = await render();
    expect(pills(tree)).toContain('connecting');
    expect(pills(tree)).not.toContain('Connected');
  });
});

describe('Research tools (spec A.8.12, C.8)', () => {
  test('closed by default: the row is there, the forms are not', async () => {
    const { tree, text } = await render();
    const toggle = researchToggle(tree);
    expect(toggle).toBeDefined();
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    expect(text()).toContain('Research tools');
    for (const id of ['setup-from', 'setup-note', 'ref-when', 'ref-case']) expect([id, has(tree, id)]).toEqual([id, false]);
    expect(text()).not.toContain('Record setup change');
    expect(text()).not.toContain('Save reference reading');
  });

  test('the toggle opens both forms', async () => {
    const { tree, text } = await render();
    await act(async () => { researchToggle(tree).props.onPress(); });
    await settle();
    expect(researchToggle(tree).props.accessibilityState).toEqual({ expanded: true });
    for (const id of ['setup-from', 'setup-note', 'ref-when', 'ref-case']) expect([id, has(tree, id)]).toEqual([id, true]);
    expect(text()).toContain('Setup changes');
    expect(text()).toContain('Reference temperature');
  });

  test('the disclosure helper opens it through IS_TOGGLE, as screensDiag.smoke does', async () => {
    const { tree } = await render();
    await openVehicleDisclosures(tree);
    await settle();
    expect(has(tree, 'setup-from')).toBe(true);
    expect(has(tree, 'ref-when')).toBe(true);
  });

  test('with no setup change open, the closed row names what is inside', async () => {
    const { text } = await render();
    expect(text()).toContain('Setup changes and reference temperatures');
    expect(text()).not.toMatch(/still open/);
  });

  test('a setup change still open is said on the closed row; a retracted or ended one is not', async () => {
    const base = { device_id: FIX.deviceId, source: 'owner' as const, detector: null, detector_version: 1, params: null,
      note: null, created_at: 0, updated_at: 0 };
    const rows = [
      { kind: 'GROUND_TEST' as const, from_s: 1_792_000_000, to_s: null, retracted_at: null },        // open: counted
      { kind: 'INSTALL_CHANGE' as const, from_s: 1_791_000_000, to_s: 1_791_003_600, retracted_at: null }, // ended
      { kind: 'INSTALL_CHANGE' as const, from_s: 1_790_000_000, to_s: null, retracted_at: 1_790_100_000 }, // retracted
    ].map((r) => ({ ...base, ...r, id: `${FIX.deviceId}:${r.kind}:${r.from_s}` }));
    for (const r of rows) {
      // eslint-disable-next-line no-await-in-loop
      expect(await DB.upsertAnnotation(r as DqAnnotation)).toBe(true);
    }
    try {
      const { tree, text } = await render();
      // Only what DQ_POLICY excludes for an open GROUND_TEST / INSTALL_CHANGE: current, charge, crank resistance.
      expect(text()).toContain('1 setup change still open: current, charge and crank resistance from its start on are '
        + 'left out until it is marked ended');
      expect(text()).not.toContain('everything from its start on');
      // Amber TEXT is the watchText token, never the watch fill (spec A.4.2; the test renders the light theme).
      const summary = tree.root.findAll((n) => (n.type as unknown) === 'Text' && typeof n.props?.children === 'string'
        && (n.props.children as string).startsWith('1 setup change still open'))[0];
      expect(summary).toBeDefined();
      expect(StyleSheet.flatten(summary.props.style).color).toBe(lightTheme.watchText);
    } finally {
      // Leave the shared database with nothing open, as the other tests expect it.
      // eslint-disable-next-line no-await-in-loop
      for (const r of rows) await DB.retractAnnotation(r.id).catch(() => false);
    }
  });
});

describe('openSetupChanges (pure)', () => {
  const { openSetupChanges } = require('../src/app/diagnostics') as typeof import('../src/app/diagnostics');
  const a = (over: Partial<DqAnnotation>): DqAnnotation => ({
    id: 'x', device_id: FIX.deviceId, kind: 'GROUND_TEST', from_s: 100, to_s: null, source: 'owner', detector: null,
    detector_version: 1, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0, ...over,
  } as DqAnnotation);

  test('counts open, unretracted interval setup changes only', () => {
    expect(openSetupChanges(null)).toBe(0);
    expect(openSetupChanges([])).toBe(0);
    expect(openSetupChanges([a({}), a({ kind: 'INSTALL_CHANGE' })])).toBe(2);
    expect(openSetupChanges([a({ to_s: 200 })])).toBe(0);
    expect(openSetupChanges([a({ retracted_at: 5 })])).toBe(0);
    // A calibration change is a point: it has no end to be open.
    expect(openSetupChanges([a({ kind: 'CALIBRATION_CHANGE' })])).toBe(0);
    // Not a setup change at all.
    expect(openSetupChanges([a({ kind: 'TEMP_FROZEN', source: 'analysis' })])).toBe(0);
  });
});

/*
 * E52 (OPEN_WORK.md, Chris 2026-12-05: "The idle current draw should also be removed since we cannot measure that
 * effectively"). Diagnostics never printed a parked-draw figure; this pins that it still does not, with the board
 * reporting a 2 h park at 200 mA, fully opened.
 */
describe('E52: no parked-draw figure on Diagnostics', () => {
  test('a board read carrying a 200 mA park: no parked draw, parked current or quiescent mean, opened or closed', async () => {
    const { fakeRawState } = require('../test-utils/fakeTransport');
    await DB.recordEstimatorState(FIX.deviceId, {
      ...fakeRawState({ parkRestAs: -0.2 * 7200, parkRestSeconds: 7200, parkAs: -0.2 * 7200, parkSeconds: 7200 }),
      parkRestIsNet: true,
    }, Math.floor(Date.now() / 1000));
    const { tree, text } = await render();
    const closed = text();
    // The research section is on every Diagnostics screen (closed by default, above), so opening it is required.
    const t = researchToggle(tree);
    expect(t).toBeDefined();
    await act(async () => { t.props.onPress(); }); await settle();
    expect(researchToggle(tree).props.accessibilityState).toEqual({ expanded: true });
    for (const s of [closed, text()]) {
      expect(s).not.toMatch(/parked draw|parked current|parked-draw|quiescent|park_rest|while parked: \d/i);
      expect(s).not.toMatch(/\b200 mA\b|\b0\.200 A\b/);
    }
  });
});
