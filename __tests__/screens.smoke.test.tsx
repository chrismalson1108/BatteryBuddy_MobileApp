/**
 * The highest-risk screens, actually rendered.
 *
 * ⚠️ A GREEN SUITE COULD NOT SEE A SCREEN (W2-042). No test imported any of the
 * route files, so a screen that threw on open - an unbound field, a read of
 * `batteries[0]` on an empty array - passed tsc and jest and crashed on
 * Chris's phone, which was the only place anyone could find out. These
 * render the screens most likely to break against one populated fixture
 * (test-utils/storeFixture.ts) and assert they produce a tree, plus the few
 * sentences whose presence or absence IS the fix:
 *
 *   - vehicle: the LiveCard does not accuse the car of a 97 mA drain on a board
 *     whose current channel was never zeroed (appB:APP-CURRENT) - and DOES on
 *     a zeroed one, so the assertion can fail;
 *   - connect: no "simulated monitors" copy (appB:APP-ID item 6);
 *   - diagnostics: a 'Last reset' row that refuses to interpret firmware
 *     0.25.0's byte, and names a task watchdog on 0.27.0 (appB:APP-RESET);
 *   - crank: no CCA implied for a crank with no temperature (W2-091).
 *
 * This is a smoke test, not a substitute for opening the screens on a phone:
 * the mocks below stand in for the router, the radio and the cloud.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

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

import * as DB from '../src/db';
import {
  FIX, fixtureStore, fixtureTransport, patchFixtureDevice, resetFixture, seedDatabase,
} from '../test-utils/storeFixture';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

/** Every string in the rendered tree, joined - what a person could read. */
function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}

/** Let effects that read SQLite or the fake transport settle. */
async function settle() {
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

let mounted: ReactTestRenderer | null = null;

async function render(el: React.ReactElement): Promise<{ tree: ReactTestRenderer; text: string }> {
  await act(async () => { mounted = TestRenderer.create(el); });
  await settle();
  const json = mounted!.toJSON();
  expect(json).not.toBeNull();
  return { tree: mounted!, text: textOf(json) };
}

beforeAll(async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
});

beforeEach(() => { resetFixture(); setParams({}); });

afterEach(async () => {
  // Unmounting clears each screen's own intervals (diagnostics polls every 5 s).
  if (mounted) await act(async () => { mounted!.unmount(); });
  mounted = null;
  jest.clearAllTimers();
});

afterAll(() => { jest.useRealTimers(); });

describe('vehicle/[id]', () => {
  const Screen = () => require('../src/app/vehicle/[id]').default;

  it('renders, and the LiveCard does not accuse the car on an unzeroed board', async () => {
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const { text } = await render(<V />);
    expect(text).toContain('Right now');
    expect(text).not.toContain('drawing with everything off');
    expect(text).toContain('never been zeroed');
  });

  it('control: the same 97 mA after two hours of rest IS flagged once the channel is zeroed', async () => {
    // Without this the assertion above could pass because the card never
    // renders the sentence at all.
    patchFixtureDevice({ zeroed: 1 });
    setParams({ id: FIX.vehicleId });
    const V = Screen();
    const { text } = await render(<V />);
    expect(text).toContain('drawing with everything off');
  });
});

describe('diagnostics', () => {
  const Screen = () => require('../src/app/diagnostics').default;

  it("renders 'Last reset' and refuses to interpret 0.25.0's reset byte", async () => {
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('Last reset');
    // Code 6 from a board before 0.26.0 is not a reset cause (resetReasonLabel).
    expect(text).toContain('not reported (firmware before 0.26)');
    expect(text).not.toContain('task watchdog');
    expect(text).toContain('Lifetime restarts');
    expect(text).toContain('RAM summary slots');
    expect(text).toContain('Waveforms kept on flash');
    expect(text).toContain('never been zeroed');
    // 0.25.0: the board's SoC uses its older line, so the caption must not
    // claim the two sides share a curve.
    expect(text).not.toContain('same curve');
    expect(text).toContain('CDR straight line');
  });

  it('names a task-watchdog reset on firmware that reports one', async () => {
    fixtureStore.setState({ transport: fixtureTransport({ firmware: '0.27.0', lastErrorCode: 6 }) });
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('task watchdog');
    expect(text).toContain('main loop was blocked');
  });

  it('says "not connected" rather than throwing with no transport', async () => {
    fixtureStore.setState({ transport: null });
    const D = Screen();
    const { text } = await render(<D />);
    expect(text).toContain('Not connected');
  });
});

describe('connect', () => {
  it('renders without promising simulated monitors', async () => {
    const C = require('../src/app/connect').default;
    const { text } = await render(<C />);
    expect(text).toContain('Nearby monitors');
    expect(text.toLowerCase()).not.toContain('simulated monitors');
    expect(text).toContain('development client');
  });
});

describe('commission', () => {
  it('renders for the fixture board', async () => {
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId });
    const C = require('../src/app/commission').default;
    const { tree } = await render(<C />);
    expect(tree.toJSON()).not.toBeNull();
  });
});

describe('crank/[id]', () => {
  const Screen = () => require('../src/app/crank/[id]').default;

  it('implies no CCA for a crank recorded without a temperature', async () => {
    setParams({ id: `${FIX.deviceId}:3` });
    fixtureStore.setState({ transport: null });
    const K = Screen();
    const { text } = await render(<K />);
    expect(text).toMatch(/Event #\s*3/);
    expect(text).not.toMatch(/≈ \d+ CCA/);
    expect(text).toContain('not without a temperature');
  });

  it('control: a crank with a temperature does imply one', async () => {
    setParams({ id: `${FIX.deviceId}:2` });
    fixtureStore.setState({ transport: null });
    const K = Screen();
    const { text } = await render(<K />);
    expect(text).toMatch(/≈ \d+ CCA/);
  });
});

describe('history/[id] and the drive list', () => {
  it('history renders the fixture cranks', async () => {
    setParams({ id: FIX.vehicleId });
    const H = require('../src/app/history/[id]').default;
    const { text } = await render(<H />);
    expect(text).toContain('3 recorded starts');
  });

  it('trips renders', async () => {
    const T = require('../src/app/(tabs)/trips').default;
    const { tree } = await render(<T />);
    expect(tree.toJSON()).not.toBeNull();
  });
});
