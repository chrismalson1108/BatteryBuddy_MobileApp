/**
 * E48 on the Drive screen: when a drive's only route was another car's (a route-refusal annotation names its fixes),
 * the map and the Route row say "No route recorded for this drive" - never that route, and never "No location was
 * recorded", which would say no phone recorded one.
 *
 * Real store, real src/db over the 733a fixture (no fixes of its own); the route is SYNTHETIC - a straight line
 * placed in the drive's window - and the screen is rendered with react-test-renderer, as tripDetailReload.test.ts.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';
import { fixKey, ROUTE_REFUSAL_DETECTOR, ROUTE_REFUSAL_KIND } from '../src/domain/routeAttribution';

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

test('a drive whose only route was another car\'s: "No route recorded for this drive", not that route', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(fixtureClockS(NAME) * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  await h.useApp.getState().refreshFleet();
  const React = require('react') as typeof import('react');
  const TR = require('react-test-renderer') as typeof import('react-test-renderer');
  const { deriveTrips } = require('../src/domain/trips') as typeof import('../src/domain/trips');
  const trips = deriveTrips(s.deviceId, await h.DB.listSamples(s.deviceId, 0), await h.DB.listCranks(s.deviceId, 500, null), {});
  const trip = trips.find((t) => t.endedAt - t.startedAt >= 600)!;
  expect(trip).toBeDefined();
  expect(await h.DB.listLocations(s.deviceId, trip.startedAt - 7200, trip.endedAt + 7200)).toEqual([]);

  // Another car's route under this board, across the drive: a fix every 5 s, 15 m/s due east.
  const fixes: [number, number, number][] = [];
  for (let t = trip.startedAt + 100; t <= trip.endedAt - 30; t += 5) {
    fixes.push([t, 41.5, -95.5 + ((t - trip.startedAt) * 15) / (111_320 * Math.cos((41.5 * Math.PI) / 180))]);
  }
  for (const [e, lat, lng] of fixes) await h.DB.recordLocation(s.deviceId, { epochS: e, lat, lng, accuracyM: 5, speedMps: 15 });

  require('expo-router').__params.current = { id: encodeURIComponent(trip.id) };
  const settle = async () => { for (let i = 0; i < 40; i++) await TR.act(async () => { await new Promise<void>((r) => setImmediate(r)); }); };
  const Trip = require('../src/app/trip/[id]').default;
  let tree!: import('react-test-renderer').ReactTestRenderer;
  await TR.act(async () => { tree = TR.create(React.createElement(Trip)); });
  await settle();
  await require('../test-utils/vehicleDisclosures').openVehicleDisclosures(tree);
  await settle();
  const text = () => JSON.stringify(tree.toJSON());
  // Control: unrefused, the route is drawn as this drive's (the board's log shows the engine running across it).
  expect(text()).toContain(`${fixes.length} location fixes`);
  expect(text()).not.toContain('No route recorded for this drive');

  // Its own phone judged it another car's (lib/routeHolds); the refusal reaches this phone.
  await h.DB.insertRouteRefusal({
    id: `${s.deviceId}:${ROUTE_REFUSAL_KIND}:${fixes[0][0]}`, device_id: s.deviceId, kind: ROUTE_REFUSAL_KIND as any,
    from_s: fixes[0][0], to_s: fixes[fixes.length - 1][0], source: 'detector', detector: ROUTE_REFUSAL_DETECTOR,
    detector_version: 1, params: { fixes: fixes.map(([e, lat, lng]) => [e, fixKey(lat, lng)]) }, note: null, retracted_at: null, created_at: 1, updated_at: 1,
  });
  // A republish with the same samples: the inputs key (annotations included) differs, so the drive reloads.
  const fleet = h.useApp.getState().fleet;
  await TR.act(async () => { h!.useApp.setState({ fleet: fleet.map((f) => ({ ...f })) }); });
  await settle();
  await require('../test-utils/vehicleDisclosures').openVehicleDisclosures(tree);
  await settle();
  expect(text()).toContain('No route recorded for this drive');
  expect(text()).toContain('another car');
  expect(text()).not.toContain('location fixes');
  expect(text()).not.toContain('No location was recorded for this drive');
  // Nothing was deleted to get there.
  expect((await h.DB.listLocations(s.deviceId, trip.startedAt - 7200, trip.endedAt + 7200)).length).toBe(fixes.length);
  await TR.act(async () => { tree.unmount(); });
});
