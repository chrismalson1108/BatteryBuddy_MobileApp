/**
 * OPEN_WORK E38, ship-gate review 119-1: while CONNECTED, Diagnostics must not credit a forced zero.
 *
 * The screen reads the Config's own `zeroed` (and zeroCoversWindow read `cfg.zeroed`), true for a forced zero, so a connected
 * forced-zero board was shown as zeroed - two-decimal net charge, the zeroed board's drift sentence - beside its own red "Zero
 * forced" row. Now `zeroedNow` is socCharge.configZeroed (zeroed and not forced), and the caveat says it as it was (bands.FORCED_ZERO_HEAD).
 * The control is the same Config with the forced bit clear: unchanged, as __tests__/screensDiag.smoke.test.tsx pins it.
 *
 * Also the disconnected fallback's wording (the fleet's calibration, zeroStateConsumers.test.tsx covers its band).
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(120_000);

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

import * as DB from '../src/db';
import { FIX, fixtureStore, fixtureTransport, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { fakeConfig } from '../test-utils/fakeTransport';

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function settle() {
  for (let i = 0; i < 12; i++) {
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
async function render(el: React.ReactElement): Promise<string> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  const r = tree as unknown as ReactTestRenderer;
  mounted.add(r);
  await settle();
  return textOf(r.toJSON()).replace(/\s+/g, ' ');
}

const nowS = () => Math.floor(Date.now() / 1000);
/** A 0.34 board zeroed a day before this boot (the screensDiag.smoke control), the forced bit as given. */
async function connected(zeroForced: boolean | null) {
  const tr = fixtureTransport({ firmware: '0.34.0' });
  tr.config = fakeConfig({ ratedCca: FIX.ratedCca, itcCountsPerC: 77, zeroed: true, zeroTempC: 25, voltsCalibrated: true, calibratedAt: nowS() - 86400, zeroForced });
  await act(async () => { fixtureStore.setState({ transport: tr }); });
}
const Screen = () => require('../src/app/diagnostics').default;

const FORCED = 'This monitor was zeroed with the force option';
const FLOOR = 'Net charge integrates the offset left after the zero';

beforeAll(async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  require('../src/app/diagnostics');
  resetFixture();
  await seedDatabase(DB);
}, 180_000);
beforeEach(() => { resetFixture(); require('expo-router').__params.current = {}; });
afterEach(async () => { await unmountAll(); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

describe('Diagnostics, connected: a forced zero is not credited', () => {
  test('control: the same Config with the forced bit clear is zeroed - two decimals, the offset floor, "set at 25 °C"', async () => {
    await connected(false);
    const Diag = Screen();
    const t = await render(<Diag />);
    expect(t).toContain('Net charge since boot -0.19 Ah');
    expect(t).toContain(FLOOR);
    expect(t).toMatch(/Current zero set at 25 °C(?! - FORCED)/);
    expect(t).not.toContain(FORCED);
    expect(t).not.toContain('FORCED, not trusted');
    // NULL zeroForced (a firmware that does not report it) is "not reported", never "forced".
    await connected(null);
    const n = await render(<Diag />);
    expect(n).toContain('Net charge since boot -0.19 Ah');
    expect(n).not.toContain(FORCED);
  });

  test('a forced zero: one decimal (not credited), the forced sentence in place of the floor, the row says FORCED', async () => {
    await connected(true);
    const Diag = Screen();
    const t = await render(<Diag />);
    expect(t).toContain('Net charge since boot -0.2 Ah');
    expect(t).not.toContain('Net charge since boot -0.19 Ah');
    expect(t).toContain(FORCED);
    expect(t).toContain('so the zero is not trusted: amps and amp-hours can be out by up to');
    expect(t).not.toContain(FLOOR);
    expect(t).toContain('Current zero set at 25 °C - FORCED, not trusted');
    // Its own red "Zero forced" row is still there, and it is no longer the only place that says so.
    expect(t).toContain('Zero forced yes');
    // Neither the zeroed board's drift sentence nor "never been zeroed".
    expect(t).not.toMatch(/Zeroed at 25 °C; the current channel drifts about/);
    expect(t).not.toContain('has never been zeroed');
    // The trip rows: the zero covers no window.
    expect(t).not.toContain("The trip's charge in and out may include time before the zero");
  });
});
