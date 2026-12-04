/**
 * E43 (f), Chris 2026-11-15: "our BLE working to the best of its ability, so
 * that we could always be logging these drives, live diagnostics, developer
 * mode, etc., all fluently". In the past he had to stop the vehicle
 * connection to use Live Diagnostics or Developer Mode.
 *
 * Here the REAL screens are rendered over the REAL store, transport and
 * bleWatch on a fake iOS (test-utils/fakeBlePlx), with the car's board linked
 * the way it is in the field - adopted from a standing request that iOS
 * completed with the app in the background. Opening Live Diagnostics, then
 * Developer Mode (and its console) on that board must use the live link:
 * no disconnect, no reconnect, the same transport object, telemetry still at
 * 2 Hz - and, in the foreground, no battery bound.
 *
 * And rule 1 ("one connection manager"): nothing under src/app or src/ui opens
 * a link of its own - every screen goes through the store's one transport.
 */
import fs from 'fs';
import path from 'path';
import type { ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-router', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), dismissTo: jest.fn() };
  return {
    __router: router,
    useRouter: () => router,
    useLocalSearchParams: () => ({}),
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => require('react').useEffect(cb, [cb]),
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { createFakeIos, type FakeIos } from '../test-utils/fakeBlePlx';
import { createFakeLocation, HOME } from '../test-utils/fakeLocation';
import { TFlag } from '../src/device/contract';

const CAR = '1c8f5733ce4a';
const PID = '6D73F774-1C8F-4733-8CE4-00000000CE4A';

/**
 * React and the renderer from the SAME module registry as the store and the
 * screens: loadStore() resets the registry, and a renderer from before it
 * would render with another copy of React (hooks then read null).
 */
let R: typeof import('react');
let TR: typeof import('react-test-renderer');
const act = (fn: () => any) => TR.act(fn);

async function settle(n = 40) { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); }
async function advance(ms: number, step = 500) {
  for (let t = 0; t < ms; t += step) {
    await act(async () => { await jest.advanceTimersByTimeAsync(Math.min(step, ms - t)); });
    await settle(4);
  }
  await settle();
}
function setAppState(s: 'active' | 'background') {
  const RN = require('react-native');
  RN.AppState.currentState = s;
  for (const [ev, fn] of (RN.AppState.addEventListener as jest.Mock).mock.calls) if (ev === 'change') fn(s);
}

let h: StoreHarness | null = null;
let ios: FakeIos;
let tree: ReactTestRenderer | null = null;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  ios = createFakeIos();
});
afterEach(async () => {
  try { if (TR) act(() => { tree?.unmount(); }); } catch { /* gone */ }
  tree = null;
  try { await h?.dispose(); } catch { /* gone */ }
  h = null;
  try { require('react-native').AppState.currentState = 'active'; } catch { /* torn down */ }
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('(f) Live Diagnostics and Developer Mode on the board that is already linked', () => {
  it('use the live link: no disconnect, no reconnect, the same transport, telemetry at 2 Hz, the console on it - and no battery bound in the foreground', async () => {
    const board = ios.addBoard({ peripheralId: PID, deviceId: CAR, inRange: false });
    board.setFlags(TFlag.AT_REST);
    const loc = createFakeLocation();
    loc.move({ ...HOME });
    h = loadStore({ ble: ios, realTripTracker: loc, storage: {
      'trip.parked': JSON.stringify({ [CAR]: { epochS: 1_000, lat: HOME.lat, lng: HOME.lng, armed: true } }),
    } });
    await h.DB.createVehicle({ id: 'veh-1', name: 'Silverback Corolla' });
    await h.DB.upsertDevice({ device_id: CAR, vehicle_id: 'veh-1', firmware: '0.46.0', hardware: 'V2', transport: 'ble',
      peripheral_id: PID, last_seen_at: 1_000 });
    R = require('react');
    TR = require('react-test-renderer');
    await act(async () => { await h!.useApp.getState().init(); });
    await advance(13_000);
    setAppState('background');
    // The car comes in range with the app in the background: the standing request completes, the link is adopted.
    board.setInRange(true);
    await advance(3_000);
    const linked = h.useApp.getState().transport as unknown as { id: string; linkOrigin: string };
    expect(linked.id).toBe(PID);
    expect(linked.linkOrigin).toBe('watch');

    // The user opens the app, then Live Diagnostics.
    setAppState('active');
    const calls = ios.log.length;
    const notif0 = ios.counters.notifications;
    const Diagnostics = require('../src/app/diagnostics').default;
    await act(async () => { tree = TR.create(R.createElement(Diagnostics)); });
    await advance(5_000);
    expect(tree!.root.findAll((n: any) => typeof n.props.children === 'string' && /Not connected to a monitor/.test(n.props.children))).toHaveLength(0);

    // Then Developer Mode, whose console attaches to the store's transport.
    act(() => { tree!.unmount(); });
    const Developer = require('../src/app/developer').default;
    await act(async () => { tree = TR.create(R.createElement(Developer)); });
    await advance(5_000);
    // The console's reply listener is on the very transport the car was adopted on.
    expect((linked as unknown as { consoleListeners: Set<unknown> }).consoleListeners.size).toBe(1);

    // Twenty minutes in the foreground on these screens, the car parked: nothing let go, nothing throttled.
    await advance(20 * 60_000, 5_000);
    expect(h.useApp.getState().transport).toBe(linked);
    expect(h.useApp.getState().connection.phase).toBe('ready');
    expect(ios.log.slice(calls).filter((l) => /^(connect|cancel|unlinked)/.test(l))).toEqual([]);
    // 2 Hz: ~2,450 frames in 20 min 10 s of foreground.
    expect(ios.counters.notifications - notif0).toBeGreaterThan(2_300);
    // The time limit below is for the machine, not the app (2026-12-04). This test plays twenty fake minutes, about
    // 2,450 telemetry frames through the real store and screens. Alone it takes about 1 s on the Mac mini, but in the
    // full suite it went past jest's default 5 s on a loaded mini (from 2026-11-20) and on the CI runner (PR #163,
    // 5.2 s). Nothing it asserts changed.
  }, 30_000);
});

describe('rule 1: one connection manager', () => {
  it('no screen or UI module opens a link of its own: only the store holds the transport', () => {
    const roots = ['app', 'ui'].map((d) => path.resolve(__dirname, '..', 'src', d));
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name)) files.push(p);
      }
    };
    roots.forEach(walk);
    expect(files.length).toBeGreaterThan(20);
    const offenders = files.filter((f) => {
      const src = fs.readFileSync(f, 'utf8');
      // The scanner (/connect lists boards; it opens no link), and nothing else from the BLE layer.
      return /new BleTransport|connectToDevice|new BleManager|bleManager\(\)|from 'react-native-ble-plx'/.test(src);
    }).map((f) => path.relative(path.resolve(__dirname, '..'), f));
    expect(offenders).toEqual([]);
  });
});
