/**
 * Opt-in bench (perf/smooth-screens), skipped unless BB_PERF_DATA names a directory of real rows
 * (test-utils/perfRealData.ts says what goes in it). It pulls them onto a fresh phone database through the REAL
 * sync.ts, then mounts each slow screen with react-test-renderer over the REAL store and src/db and times mount to
 * settled, with the main functions each screen runs timed inclusively (BB_PERF_NOINST=1 for honest totals,
 * BB_PERF_TEXT_OUT=<file> to dump every screen's text with all sections open, for a before/after diff,
 * BB_PERF_ONLY=trips,trip,vehicle,crank,history, BB_PERF_REPEAT=n, BB_PERF_NOW=<epoch s>). Prints; asserts nothing.
 *
 *   BB_PERF_DATA=../perfdata BB_PERF_NOINST=1 npx jest __tests__/screenLoads.bench.test.ts
 */
import type { ReactTestRenderer } from 'react-test-renderer';
// Required after loadStore (its resetModules): the screens must share this React.
let React: typeof import('react');
let TestRenderer: typeof import('react-test-renderer');
let act: typeof import('react-test-renderer').act;
import { loadStore } from '../test-utils/storeHarness';
import { PERF_DIR, realCloud } from '../test-utils/perfRealData';

jest.setTimeout(1_800_000);
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __params: params, __router: router,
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
jest.mock('expo-location', () => ({ getForegroundPermissionsAsync: async () => ({ status: 'granted' }), getBackgroundPermissionsAsync: async () => ({ status: 'granted' }) }));
jest.mock('react-native-maps', () => {
  const R = require('react');
  const C = ({ children }: any) => R.createElement('Map', null, children);
  return { __esModule: true, default: C, Polyline: (p: any) => R.createElement('Polyline', { n: p.coordinates.length }), Marker: () => null, PROVIDER_DEFAULT: null };
});
jest.mock('expo-camera', () => ({}));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const run = PERF_DIR ? test : test.skip;
const NOW_S = Number(process.env.BB_PERF_NOW ?? 1794344000);
const REPEAT = Number(process.env.BB_PERF_REPEAT ?? 3);

const timers = new Map<string, { n: number; ms: number }>();
function instrument(mod: any, label: string, names?: string[]) {
  for (const k of names ?? Object.keys(mod)) {
    const f = mod[k];
    if (typeof f !== 'function' || /^[A-Z]/.test(k)) continue;
    const key = `${label}.${k}`;
    try {
      jest.spyOn(mod, k).mockImplementation(function (this: any, ...a: any[]) {
        const t0 = performance.now();
        const r = f.apply(this, a);
        const done = () => { const e = timers.get(key) ?? { n: 0, ms: 0 }; e.n++; e.ms += performance.now() - t0; timers.set(key, e); };
        if (r && typeof r.then === 'function') return r.then((v: any) => { done(); return v; }, (err: any) => { done(); throw err; });
        done(); return r;
      });
    } catch { /* not configurable */ }
  }
}
function report(title: string) {
  const rows = [...timers.entries()].filter(([, v]) => v.ms >= 2).sort((a, b) => b[1].ms - a[1].ms).slice(0, 30);
  console.log(`--- ${title}\n${rows.map(([k, v]) => `${v.ms.toFixed(0).padStart(7)} ms ${String(v.n).padStart(5)}x ${k}`).join('\n')}`);
  timers.clear();
}
async function settle(n = 40) {
  for (let i = 0; i < n; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise<void>((r) => setImmediate(r)); });
  }
}
const textOf = (node: any): string => node == null ? '' : typeof node === 'string' || typeof node === 'number' ? String(node)
  : Array.isArray(node) ? node.map(textOf).join(' ') : textOf(node.children ?? null);

async function timeMount(label: string, el: () => any, params: Record<string, string>, ready: (s: string, tree: ReactTestRenderer) => boolean, after?: (tree: ReactTestRenderer) => Promise<void>) {
  const out: number[] = [];
  let text = '';
  let elems = 0;
  for (let i = 0; i < REPEAT; i++) {
    require('expo-router').__params.current = params;
    const t0 = performance.now();
    let tree!: ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(el()); });
    for (let g = 0; g < 400; g++) {
      await settle(1);
      text = textOf(tree.toJSON());
      if (ready(text, tree)) break;
    }
    if (after) await after(tree);
    await settle(5);
    if (process.env.BB_PERF_TEXT_OUT && i === REPEAT - 1) {
      await require('../test-utils/vehicleDisclosures').openVehicleDisclosures(tree);
      await settle(20);
      text = textOf(tree.toJSON());
    }
    out.push(performance.now() - t0);
    elems = tree.root.findAll(() => true).length;
    const lines = tree.root.findAll((n) => (n.type as unknown) === 'Polyline').length;
    const paths = tree.root.findAll((n) => (n.type as any)?.displayName === 'Path' || (n.type as any)?.name === 'Path').length;
    if (lines || paths) console.log(`${label}: ${lines} map polylines, ${paths} SVG paths`);
    await act(async () => { tree.unmount(); });
    report(`${label} run ${i + 1}: ${out[i].toFixed(0)} ms`);
  }
  console.log(`=== ${label}: ${out.map((x) => x.toFixed(0)).join(' / ')} ms; ${elems} host+composite nodes\n${text.replace(/\s+/g, ' ').slice(0, 300)}`);
  if (process.env.BB_PERF_TEXT_OUT) {
    require('fs').appendFileSync(process.env.BB_PERF_TEXT_OUT, `\n=== ${label}\n${text.replace(/\s+/g, ' ').replace(/ (?=[A-Z0-9])/g, '\n')}\n`);
  }
  return out;
}

run('screens on real data', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW_S * 1000);
  const { cloud } = realCloud(PERF_DIR, (process.env.BB_PERF_DEVICES ?? '1c8f5733cfae,441d644f733a,1cc3abf50692').split(','), NOW_S * 1000);
  const h = loadStore({ cloud, realSync: true, online: true });
  React = require('react'); TestRenderer = require('react-test-renderer'); act = TestRenderer.act;
  await h.fakes.syncToCloud();
  // BB_PERF_DB_OUT=<file>: write the pulled phone database out (a Simulator's Documents/SQLite/batterybuddy.db).
  if (process.env.BB_PERF_DB_OUT) await (await h.DB.db()).execAsync(`VACUUM INTO '${process.env.BB_PERF_DB_OUT.replace(/'/g, "''")}'`);
  let t = performance.now();
  await h.useApp.getState().refreshFleet();
  console.log('refreshFleet cold', Math.round(performance.now() - t));
  for (const [m, l] of [
    ['../src/domain/trips', 'trips'], ['../src/domain/tripBands', 'tripBands'], ['../src/domain/tripStory', 'tripStory'],
    ['../src/domain/route', 'route'], ['../src/lib/tempHealth', 'tempHealth'], ['../src/lib/tripParkData', 'tripPark'],
    ['../src/db', 'DB'], ['../src/state/fleetHealth', 'fleetHealth'], ['../src/domain/history', 'history'],
    ['../src/domain/terminalTrend', 'terminalTrend'], ['../src/domain/restReadings', 'restReadings'],
    ['../src/domain/frozenTemp', 'frozenTemp'], ['../src/lib/crankTrace', 'crankTrace'], ['../src/lib/earlierBoardHistory', 'earlier'],
    ['../src/domain/firmwareTimeline', 'fwTimeline'], ['../src/domain/trace', 'trace'], ['../src/domain/restClock', 'restClock'],
    ['../src/domain/sohEstimation', 'soh'], ['../src/domain/vehicleView', 'vehicleView'], ['../src/lib/weakVerdicts', 'weak'],
  ] as const) if (!process.env.BB_PERF_NOINST) instrument(require(m), l);
  t = performance.now();
  await h.useApp.getState().refreshFleet();
  console.log('refreshFleet warm', Math.round(performance.now() - t));
  report('refreshFleet warm');

  const fleet = h.useApp.getState().fleet;
  const vid = fleet[0].vehicle.id;
  const dev = fleet[0].device!.device_id;
  const only = (process.env.BB_PERF_ONLY ?? 'trips,trip,vehicle,crank,history').split(',');

  if (only.includes('trips')) {
    const Trips = require('../src/app/(tabs)/trips').default;
    await timeMount('Trips tab', () => React.createElement(Trips), {}, (s) => /drive/.test(s) && !/No drives yet/.test(s));
  }
  // The biggest drive on the current board, by the derived trips.
  const { deriveTrips } = require('../src/domain/trips');
  const log = await h.DB.listSamples(dev, 0);
  const cr = await h.DB.listCranks(dev, 500, null);
  const trips = deriveTrips(dev, log, cr, { shuntMicroOhm: null });
  timers.clear();
  const big = [...trips].sort((a: any, b: any) => (b.endedAt - b.startedAt) - (a.endedAt - a.startedAt))[0];
  console.log('trips', trips.length, 'biggest', big?.id, big && (big.endedAt - big.startedAt), 's', log.filter((p: any) => p.epoch_s >= big.startedAt && p.epoch_s <= big.endedAt).length, 'rows');
  if (only.includes('trip') && big) {
    const Trip = require('../src/app/trip/[id]').default;
    // Loaded when "Loading drive…" goes: the view is committed in one update (DriveView). The trace's caption it waited
    // for is under a drop-down since E37.
    await timeMount('Trip detail (biggest)', () => React.createElement(Trip), { id: encodeURIComponent(big.id) }, (s) => /location fixes|route is drawn/.test(s) && !/Loading drive/.test(s));
  }
  if (only.includes('vehicle')) {
    const Vehicle = require('../src/app/vehicle/[id]').default;
    await timeMount('Vehicle', () => React.createElement(Vehicle), { id: vid }, (s) => /Last start/.test(s) && /State of health/.test(s), async () => { await settle(60); });
  }
  if (only.includes('crank')) {
    const Crank = require('../src/app/crank/[id]').default;
    const last = cr[0];
    await timeMount('Crank detail (last start)', () => React.createElement(Crank), { id: `${dev}:${last.seq}`, vehicle: vid }, (s) => /mΩ|Resistance/.test(s) && !/Loading/.test(s), async () => { await settle(30); });
  }
  if (only.includes('history')) {
    const History = require('../src/app/history/[id]').default;
    await timeMount('History', () => React.createElement(History), { id: vid }, (s) => /start/.test(s), async () => { await settle(60); });
  }
  await h.dispose();
});
