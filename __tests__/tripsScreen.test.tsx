/**
 * The Trips tab's load: when it runs, which result wins, and when it spins.
 *
 * ⚠️ THREE DEFECTS IN ONE useCallback (W2-127, W2-061, appA:APP-08 item 5).
 *   - load depended on `fleet`, and the store republishes the fleet array on
 *     every refreshFleet (a sync, a new estimator row, an alert) - so the tab
 *     re-read 14 days of samples per board each time anything changed, not
 *     only when a board was added or removed;
 *   - two overlapping loads both wrote their results, so the OLDER one, if it
 *     finished last, replaced the newer list with a stale one;
 *   - every one of those background reloads showed the pull-to-refresh
 *     spinner, which then looked like the tab refreshing itself for no reason.
 *
 * The database is mocked here (not the shim) so a test can hold one board's
 * read open while another load runs past it.
 */
import React from 'react';
import { RefreshControl, ScrollView } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/db', () => ({
  listSamples: jest.fn(async () => []),
  listCranks: jest.fn(async () => []),
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    useRouter: () => router,
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
  };
});

import * as DB from '../src/db';
import { fixtureStore, resetFixture } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

const listSamples = DB.listSamples as unknown as jest.Mock;
const listCranks = DB.listCranks as unknown as jest.Mock;

const A = 'aaaaaaaaaaaa';
const B = 'bbbbbbbbbbbb';

/** One fleet entry per board id; a fresh object every call, as refreshFleet makes. */
function fleetOf(...ids: string[]) {
  return ids.map((id, i) => ({
    vehicle: { id: `veh-${id}`, name: `Car ${i + 1}` },
    battery: null,
    device: { device_id: id, zeroed: 0 },
    soh: null, socState: null, lastSample: null, openAlerts: 0, worstSeverity: null,
  }));
}

/** A crank the screen lists as "Crank <seq>" (no epoch, no drive). */
const crank = (seq: number) => ({
  seq, epochS: null, uptimeMs: 0, vRest: 12.6, vMin: 9.5, iPeak: -400, durationMs: 700,
  rInt: 0.005, ccaEst: 600, tempC: 18, sampleCount: 3000, flags: 0, bucketMs: 0.256,
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}

async function settle() {
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

let tree: ReactTestRenderer | null = null;

async function mount() {
  const T = require('../src/app/(tabs)/trips').default;
  await act(async () => { tree = TestRenderer.create(<T />); });
  await settle();
  return tree!;
}

/** The RefreshControl the ScrollView was given. */
function refreshing(): boolean {
  const sv = tree!.root.findByType(ScrollView);
  const rc = sv.props.refreshControl as React.ReactElement<React.ComponentProps<typeof RefreshControl>>;
  return !!rc.props.refreshing;
}

beforeAll(() => { require('../src/app/(tabs)/trips'); }, 60_000);

beforeEach(() => {
  resetFixture();
  listSamples.mockReset().mockImplementation(async () => []);
  listCranks.mockReset().mockImplementation(async () => []);
});

afterEach(async () => {
  if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); }
});

describe('Trips tab load', () => {
  test('a fleet republished with the same boards does not re-read the log', async () => {
    fixtureStore.setState({ fleet: fleetOf(A) });
    await mount();
    expect(listSamples).toHaveBeenCalledTimes(1);

    // refreshFleet after a sync: same board, new objects, new array.
    await act(async () => { fixtureStore.setState({ fleet: fleetOf(A) }); });
    await settle();
    expect(listSamples).toHaveBeenCalledTimes(1);

    // Control: a board joining the fleet DOES reload.
    await act(async () => { fixtureStore.setState({ fleet: fleetOf(A, B) }); });
    await settle();
    expect(listSamples).toHaveBeenCalledTimes(3);
  });

  test('an older load that finishes last does not overwrite the newer one', async () => {
    const slowA = deferred<any[]>();
    listCranks.mockImplementation(async (id: string) => (id === A ? slowA.promise : [crank(2)]));

    fixtureStore.setState({ fleet: fleetOf(A) });
    await mount();                                  // load 1: parked on board A's cranks

    await act(async () => { fixtureStore.setState({ fleet: fleetOf(B) }); });
    await settle();                                 // load 2: finished
    // E30: the starts with no drive are a drop-down, closed by default. Opened here and left open, so the stale
    // load's row would be on screen if it landed.
    await openVehicleDisclosures(tree!);
    expect(textOf(tree!.toJSON())).toContain('Crank 2');

    await act(async () => { slowA.resolve([crank(1)]); });
    await settle();                                 // load 1 finishes last
    const text = textOf(tree!.toJSON());
    expect(text).toContain('Crank 2');
    expect(text).not.toContain('Crank 1');
  });

  test('a background reload does not show the pull-to-refresh spinner; a pull does', async () => {
    const slow = deferred<any[]>();
    listCranks.mockImplementation(async () => slow.promise);
    fixtureStore.setState({ fleet: fleetOf(A) });
    await mount();
    expect(listCranks).toHaveBeenCalledTimes(1);
    expect(refreshing()).toBe(false);               // the focus load is in flight
    await act(async () => { slow.resolve([]); });
    await settle();

    // Control: the user's own pull spins until its load finishes.
    const pull = deferred<any[]>();
    listCranks.mockImplementation(async () => pull.promise);
    const sv = tree!.root.findByType(ScrollView);
    await act(async () => { sv.props.refreshControl.props.onRefresh(); });
    await settle();
    expect(refreshing()).toBe(true);
    await act(async () => { pull.resolve([]); });
    await settle();
    expect(refreshing()).toBe(false);
  });
});
