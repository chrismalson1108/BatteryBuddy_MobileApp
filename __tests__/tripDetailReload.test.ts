/**
 * perf/smooth-screens: an open drive no longer re-reads the board's whole log on every fleet refresh.
 *
 * The store republishes `fleet` after every sync, pull and alert pass. The drive screen re-read the log, re-derived
 * every drive and rebuilt the story, route and bands each time (about 0.5 s of node time on a 5 h 43 min drive of
 * 1c8f5733cfae). It now reloads when what it reads from the fleet changes - the board's owner, battery size, zeroed
 * flag, or its newest sample (new data) - and on every refresh while the drive is still in progress.
 *
 * Real store, real src/db over the real 733a fixture; the screen is rendered with react-test-renderer.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';

jest.setTimeout(300_000);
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
  };
});
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  getBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
}));
jest.mock('react-native-maps', () => ({ __esModule: true, default: () => null, Polyline: () => null, Marker: () => null }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const NAME = '441d644f733a_20260929_20261020';
let h: StoreHarness | null = null;
afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

test('a fleet republished with the same board and data does not reload the drive; new data does', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(fixtureClockS(NAME) * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  await h.useApp.getState().refreshFleet();
  // The screen and its renderer from the store's own module registry (loadStore resets modules).
  const React = require('react') as typeof import('react');
  const TR = require('react-test-renderer') as typeof import('react-test-renderer');
  const { deriveTrips } = require('../src/domain/trips') as typeof import('../src/domain/trips');
  const trips = deriveTrips(s.deviceId, await h.DB.listSamples(s.deviceId, 0), await h.DB.listCranks(s.deviceId, 500, null), {});
  expect(trips.length).toBeGreaterThan(0);
  require('expo-router').__params.current = { id: encodeURIComponent(trips[0].id) };
  const listSamples = jest.spyOn(h.DB, 'listSamples');
  const settle = async () => { for (let i = 0; i < 40; i++) await TR.act(async () => { await new Promise<void>((r) => setImmediate(r)); }); };

  const Trip = require('../src/app/trip/[id]').default;
  let tree!: import('react-test-renderer').ReactTestRenderer;
  await TR.act(async () => { tree = TR.create(React.createElement(Trip)); });
  await settle();
  const reads = () => listSamples.mock.calls.filter((c) => c[1] === 0).length;   // the whole-log read
  expect(reads()).toBe(1);
  const text = () => JSON.stringify(tree.toJSON());
  expect(text()).toContain('readings. Green is charge going in');
  const before = text();

  // refreshFleet after a sync that brought nothing for this board: new objects, new array, same content.
  const fleet = h.useApp.getState().fleet;
  await TR.act(async () => { h!.useApp.setState({ fleet: fleet.map((f) => ({ ...f })) }); });
  await settle();
  expect(reads()).toBe(1);
  expect(text()).toBe(before);

  // Control: the board logged something new - the drive reloads.
  await TR.act(async () => {
    h!.useApp.setState({ fleet: fleet.map((f) => ({ ...f, lastSample: f.lastSample ? { ...f.lastSample, epoch_s: f.lastSample.epoch_s + 30 } : f.lastSample })) });
  });
  await settle();
  expect(reads()).toBe(2);
  await TR.act(async () => { tree.unmount(); });
});
