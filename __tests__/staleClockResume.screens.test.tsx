/**
 * E36, the audit of the same fault elsewhere: text worked out from Date.now() in a screen's own body ("Updated 5m ago",
 * "Last checked 5 min ago") is only as fresh as the screen's last render, and nothing makes a screen render again when
 * the app is brought back after a few hours - nothing it reads has changed. Each screen below asks lib/clock's
 * useRenderOnResume to render it again when the app returns to the foreground, and reads the clock afresh.
 *
 * Not "every minute": a poll would render the 2,000-line car screen sixty times an hour for one caption.
 * The Trips tab's own day label is in tripsTodayLabel.screens.test.tsx.
 */
import React from 'react';
import { AppState, Text } from 'react-native';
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
import { useLocalDay, useRenderOnResume } from '../src/lib/clock';
import { FIX, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';

const H = 3600;
const START = new Date(2026, 10, 10, 20, 0, 0).getTime();

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');

async function settle() {
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

let handlers: Array<(s: string) => void> = [];
const appState = (s: string) => act(async () => { for (const h of [...handlers]) h(s); });
const hoursPass = (h: number) => jest.setSystemTime(Date.now() + h * H * 1000);

let tree: ReactTestRenderer | null = null;
async function mount(el: React.ReactElement): Promise<ReactTestRenderer> {
  await act(async () => { tree = TestRenderer.create(el); });
  await settle();
  return tree!;
}

beforeAll(async () => {
  // Charged here, under its own budget, rather than to the first test (the screens' first require is slow).
  require('../src/app/vehicle/[id]');
  require('../src/app/(tabs)/alerts');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(START);
  resetFixture();
  await seedDatabase(DB);
}, 180_000);

beforeEach(() => {
  jest.setSystemTime(START);
  resetFixture();
  require('expo-router').__params.current = {};
  handlers = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((event: string, handler: (s: string) => void) => {
    if (event === 'change') handlers.push(handler);
    return { remove: () => { handlers = handlers.filter((h) => h !== handler); } };
  }) as any);
});

afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
  jest.restoreAllMocks();
});

afterAll(() => { jest.useRealTimers(); });

describe('lib/clock hooks', () => {
  it('useRenderOnResume renders again when the app becomes active, and not for any other state', async () => {
    let renders = 0;
    const Probe = () => { useRenderOnResume(); renders += 1; return <Text>{`read at ${Date.now()}`}</Text>; };
    const r = await mount(<Probe />);
    const first = renders;
    const before = flat(r);
    hoursPass(3);
    await appState('background');
    await appState('inactive');
    expect(renders).toBe(first);
    expect(flat(r)).toBe(before);
    await appState('active');
    expect(renders).toBe(first + 1);
    expect(flat(r)).not.toBe(before);
  });

  it('useLocalDay reports no change, and renders nothing, when the app returns on the same day', async () => {
    let renders = 0;
    const Probe = () => { const { today } = useLocalDay(); renders += 1; return <Text>{today}</Text>; };
    const r = await mount(<Probe />);
    const first = renders;
    expect(flat(r)).toBe('2026-11-10');
    hoursPass(1);
    await appState('active');
    expect(renders).toBe(first);
    hoursPass(5);
    await appState('active');
    expect(flat(r)).toBe('2026-11-11');
  });
});

describe('Alerts tab: "Last checked ..." on the empty list', () => {
  it('moves on when the app returns hours later; it was "5 min ago" for ever', async () => {
    fixtureStore.setState({ alertsCheckedAt: Date.now() - 5 * 60_000 });
    const A = require('../src/app/(tabs)/alerts').default;
    const r = await mount(<A />);
    expect(flat(r)).toContain('Last checked 5 min ago');
    hoursPass(3);
    await appState('active');
    expect(flat(r)).toContain('Last checked 3 h ago');
    expect(flat(r)).not.toContain('5 min ago');
  });
});

describe('Vehicle screen: "Updated ..." on the connection banner', () => {
  it('moves on when the app returns hours later', async () => {
    const base = fixtureStore.getState().fleet[0];
    const nowS = Math.floor(Date.now() / 1000);
    // Not connected, so the banner says how old the newest data is.
    fixtureStore.setState({
      connection: { phase: 'idle' }, activeDeviceId: null, telemetry: null,
      fleet: [{ ...base, lastSample: { epoch_s: nowS - 5 * 60, volts: 12.61, amps: -0.097, temp_c: 21, soc: null } }],
    });
    require('expo-router').__params.current = { id: FIX.vehicleId };
    const V = require('../src/app/vehicle/[id]').default;
    const r = await mount(<V />);
    // E46 P1a (spec B.4 fmtAgo, A.7 "Why this status" item 5): the one relative format, "5 min ago" / "3 h ago", so the
    // hero's "Updated" reads the same number as "Why this status" (one floored the age and the other rounded it).
    expect(flat(r)).toContain('Updated 5 min ago');
    hoursPass(3);
    await appState('active');
    expect(flat(r)).toContain('Updated 3 h ago');
    expect(flat(r)).not.toContain('Updated 5 min ago');
    expect(flat(r)).not.toContain('Updated 5m ago');
  });
});
