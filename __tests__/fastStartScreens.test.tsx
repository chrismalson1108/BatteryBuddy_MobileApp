/**
 * F1 fast-start, the screens: the home tab and the vehicle screen say how old the figures are while the
 * fleet is the one kept from the last launch ("Updating… (as of HH:MM)"), say the refresh failed when it
 * did, and say nothing once this launch's refresh has landed. A first launch with no cache says it is
 * loading instead of showing an empty list. Rendered against the stand-in store (test-utils/storeFixture);
 * SYNTHETIC, like screens.smoke.test.tsx, whose mocks this file repeats.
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
// The fleet tab reads insets; the library ships this mock for exactly that.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);


import * as DB from '../src/db';
import { FIX, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}

let mounted: ReactTestRenderer | null = null;
async function render(el: React.ReactElement): Promise<string> {
  if (mounted) { const m = mounted; mounted = null; await act(async () => { m.unmount(); }); }
  await act(async () => { mounted = TestRenderer.create(el); });
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setImmediate(r)); });
  return textOf(mounted!.toJSON()).replace(/\s+/g, ' ');
}

const Fleet = () => require('../src/app/(tabs)/index').default;
const Vehicle = () => require('../src/app/vehicle/[id]').default;
const AT = new Date(2026, 9, 21, 14, 5).getTime();

beforeAll(async () => {
  require('../src/app/(tabs)/index');
  require('../src/app/vehicle/[id]');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(new Date(2026, 9, 21, 14, 7));
  resetFixture();
  await seedDatabase(DB);
}, 180_000);

beforeEach(() => { resetFixture(); setParams({}); });

afterEach(async () => {
  if (mounted) { const m = mounted; mounted = null; await act(async () => { m.unmount(); }); }
  jest.clearAllTimers();
});

afterAll(() => { jest.useRealTimers(); });

describe('home tab', () => {
  it('cached fleet: the cards and "Updating… (as of 14:05)"', async () => {
    fixtureStore.setState({ fleetCachedAt: AT, fleetRefreshError: null });
    const F = Fleet();
    const text = await render(<F />);
    expect(text).toContain(FIX.vehicleName);
    expect(text).toContain('Updating… (as of 14:05)');
    expect(text).not.toContain('Could not update');
  });

  it('refresh failed behind the cache: says so, keeps the time', async () => {
    fixtureStore.setState({ fleetCachedAt: AT, fleetRefreshError: 'malformed row' });
    const F = Fleet();
    const text = await render(<F />);
    expect(text).toContain('Could not update. Showing figures as of 14:05.');
    expect(text).not.toContain('Updating…');
  });

  it('fresh fleet: no line at all', async () => {
    fixtureStore.setState({ fleetCachedAt: null, fleetRefreshError: null });
    const F = Fleet();
    const text = await render(<F />);
    expect(text).toContain(FIX.vehicleName);
    expect(text).not.toContain('Updating…');
    expect(text).not.toContain('as of');
    expect(text).not.toContain('Loading your vehicles');
  });

  it('first launch, no cache, refresh not landed: "Loading your vehicles…", not an empty fleet', async () => {
    fixtureStore.setState({ ready: false, fleet: [], fleetCachedAt: null, startupError: null });
    const F = Fleet();
    const text = await render(<F />);
    expect(text).toContain('Loading your vehicles…');
    expect(text).not.toContain('No vehicles yet');
  });
});

describe('vehicle screen', () => {
  it('cached fleet: "Updating… (as of 14:05)" above the gauges; gone when fresh', async () => {
    setParams({ id: FIX.vehicleId });
    fixtureStore.setState({ fleetCachedAt: AT, fleetRefreshError: null });
    const V = Vehicle();
    let text = await render(<V />);
    expect(text).toContain('Updating… (as of 14:05)');
    fixtureStore.setState({ fleetCachedAt: null });
    text = await render(<V />);
    expect(text).not.toContain('Updating…');
  });

  it('refresh failed behind the cache: says so', async () => {
    setParams({ id: FIX.vehicleId });
    fixtureStore.setState({ fleetCachedAt: AT, fleetRefreshError: 'malformed row' });
    const V = Vehicle();
    const text = await render(<V />);
    expect(text).toContain('Could not update. Showing figures as of 14:05.');
  });
});
