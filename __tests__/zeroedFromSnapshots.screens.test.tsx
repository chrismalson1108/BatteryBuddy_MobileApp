/**
 * OPEN_WORK E38: a phone that never connected to a board showed a zeroed board as never zeroed.
 *
 * The Silverback Corolla's board 1c8f5733ce4a was zeroed at 27 °C on 2026-11-10 (board stamp 1794351923, zero_counts
 * 543). Its 19:36 CST drive read, on Chris's phone (which had read the board's Config, devices.zeroed = 1):
 * "Zeroed at 27 °C", "+0.10 Ah ± 0.07 Ah", the alternator replaced more than the drive used. On a phone whose database
 * was built from the cloud (devices.zeroed NULL: the column is local-only, sync.ts "zeroed has no cloud column") it read
 * "never been zeroed ... 992 mA", "± 0.14 Ah", "No clear gain or loss" - the NULL vetoed the synced device_calibration
 * snapshots that record the zero (tripBands.tripCalAt).
 *
 * The rows are the board's own, as a phone pulls them (fixtures/corollaZero_1c8f5733ce4a_2026-11-10.json: samples,
 * cranks, annotations and calibration snapshots; no location rows). The drive screen and the Trips tab are rendered
 * over the real src/db with the store's fleet as each phone would hold it. The zero decision is
 * domain/zeroState.ts boardZeroState; its rule is pinned in __tests__/zeroState.test.ts.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(240_000);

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
import type { CrankRow } from '../src/db';
import { deriveTrips, type Trip } from '../src/domain/trips';
import { clearBoardTripsCache } from '../src/lib/tripsData';
import { fixtureStore, resetFixture } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

const FX = require('./fixtures/corollaZero_1c8f5733ce4a_2026-11-10.json') as {
  header: { device: string; vehicle: string; battery: { rated_ah: number; rated_cca: number; chemistry: number; installed_at: number } };
  samples: [number, number, number, number | null, number | null][];
  cranks: Record<string, any>[];
  annotations: Record<string, any>[];
  calibration: Record<string, any>[];
};

const REAL = FX.header.device;
/** The crank that started the 19:36 CST drive (2026-11-11 01:36:18 UTC). */
const START_S = 1794360978;
/** The fixture's newest sample + 600 s: the clock every case runs at. */
const NOW_S = FX.samples[FX.samples.length - 1][0] + 600;

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function settle() {
  for (let i = 0; i < 20; i++) {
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
async function mount(el: React.ReactElement): Promise<ReactTestRenderer> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  const r = tree as unknown as ReactTestRenderer;
  mounted.add(r);
  await settle();
  return r;
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');

type Snapshots = 'real' | 'none' | 'zeroed-only' | Record<string, any>[];

/**
 * The Corolla's board as a phone holds it, under `dev`: its vehicle, battery and device row (devices.zeroed =
 * `zeroed`), its log, starts and annotations, and the calibration snapshots `snaps` says.
 */
async function seedBoard(dev: string, zeroed: 0 | 1 | null, snaps: Snapshots): Promise<{ summary: any }> {
  const vid = `veh-${dev}`;
  const bid = `bat-${dev}`;
  const b = FX.header.battery;
  await DB.createVehicle({ id: vid, name: FX.header.vehicle });
  await DB.createBattery({ id: bid, vehicle_id: vid, device_id: dev, chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah, installed_at: b.installed_at });
  await DB.upsertDevice({ device_id: dev, vehicle_id: vid, firmware: '0.46.0', hardware: 'V1', transport: 'ble', peripheral_id: `p-${dev}`, last_seen_at: NOW_S, zeroed });
  await DB.insertSamples(dev, FX.samples.map(([epochS, volts, amps, tempC, soc]) => ({ epochS, volts, amps, tempC, soc })) as any);
  await DB.insertCranks(dev, { id: bid, startEpoch: null }, FX.cranks.map((c) => DB.rowToCrank({ ...c, device_id: dev, battery_id: bid } as CrankRow)));
  // The detector's ids are scoped to the board (expectedAnnotationId), so a copy under another id carries its own.
  await DB.insertPulledAnnotations(FX.annotations.map((a) => ({ ...a, device_id: dev, id: String(a.id).replace(REAL, dev) })));
  const rows = snaps === 'real' ? FX.calibration
    : snaps === 'none' ? []
      : snaps === 'zeroed-only' ? FX.calibration.filter((c) => c.zeroed === 1)
        : snaps;
  await DB.insertCloudCalibrations(rows.map((c) => ({ ...c, device_id: dev })));
  const base = fixtureStore.getState().fleet[0];
  const summary = {
    ...base,
    vehicle: { ...base.vehicle, id: vid, name: FX.header.vehicle, make: 'Toyota', model: 'Corolla' },
    battery: { ...base.battery, id: bid, vehicle_id: vid, device_id: dev, chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah, installed_at: b.installed_at },
    device: { ...base.device, device_id: dev, vehicle_id: vid, firmware: '0.46.0', peripheral_id: `p-${dev}`, zeroed },
    soh: null, socState: null, lastSample: null,
  };
  return { summary };
}
function only(summary: any) {
  fixtureStore.setState({ fleet: [summary], activeDeviceId: 'none-connected', transport: null, telemetry: null });
}
/** The 19:36 drive as the board's log derives it. */
async function theDrive(dev: string): Promise<Trip> {
  const trips = deriveTrips(dev, await DB.listSamples(dev, 0, NOW_S), await DB.listCranks(dev, 500, null), { shuntMicroOhm: 100 });
  const t = trips.find((x) => x.startedAt >= START_S - 120 && x.startedAt <= START_S + 120);
  if (!t) throw new Error(`no drive near ${START_S} on ${dev}`);
  return t;
}
async function driveScreen(dev: string): Promise<string> {
  const t = await theDrive(dev);
  setParams({ id: `${dev}:${t.startedAt}` });
  const D = require('../src/app/trip/[id]').default;
  const tree = await mount(<D />);
  // E37 (#116): the drive's figures are under its drop-downs.
  await openVehicleDisclosures(tree);
  await settle();
  return flat(tree);
}
/** Press the first control with this testID under `node`. */
async function press(node: ReactTestInstance, testID: string) {
  const c = node.findAll((n) => n.props?.testID === testID && typeof n.props.onPress === 'function')[0];
  if (!c) throw new Error(`no ${testID}`);
  await act(async () => { c.props.onPress(); });
  await settle();
}
/**
 * The Trips tab's text and the text of drive `id`'s card, with its Details and its caveat open (E47: the caveat that
 * was a card over the list is under each drive's own Details, "About these numbers").
 */
async function tripsTab(id: string): Promise<{ tab: string; card: string }> {
  clearBoardTripsCache();
  const T = require('../src/app/(tabs)/trips').default;
  const r = await mount(<T />);
  const card = r.root.findAll((n) => n.props?.trip?.id === id && 'bands' in n.props)[0];
  if (!card) throw new Error(`no card for ${id}`);
  await press(card, 'trips-drive-details-toggle');
  await press(card, 'trips-drive-caveat-toggle');
  return { tab: flat(r), card: textOf(card).replace(/\s+/g, ' ') };
}

const ZEROED_SENTENCE = 'Zeroed at 27 °C';
const UNZEROED_SENTENCE = 'This monitor\'s current channel has never been zeroed';
/** The band of the drive's net charge as the drive screen prints it ("+0.10 Ah ± 0.07 Ah"). */
const bandOf = (text: string): string | null => text.match(/[+-]?\d+\.\d+ Ah ± (\d+\.\d+) Ah/)?.[1] ?? null;

beforeAll(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(NOW_S * 1000);
  for (const m of ['../src/app/trip/[id]', '../src/app/(tabs)/trips']) require(m);
});
beforeEach(() => { resetFixture(); setParams({}); jest.setSystemTime(NOW_S * 1000); });
afterEach(async () => { await unmountAll(); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

describe('the Corolla\'s 19:36 drive reads the same on every phone (E38)', () => {
  let cloudDrive = '';
  let connectedDrive = '';

  it('a phone that never connected (devices.zeroed NULL, the snapshots pulled): zeroed at 27 °C, ± 0.07 Ah, gained', async () => {
    const dev = REAL;
    const { summary } = await seedBoard(dev, null, 'real');
    only(summary);
    cloudDrive = await driveScreen(dev);
    expect(cloudDrive).toContain(ZEROED_SENTENCE);
    expect(cloudDrive).not.toContain(UNZEROED_SENTENCE);
    expect(cloudDrive).toContain('+0.10 Ah ± 0.07 Ah');
    expect(cloudDrive).toContain('The alternator replaced more than the drive used');
    expect(cloudDrive).not.toContain('cannot say whether the alternator put back');
  });

  it('the phone that read the board (devices.zeroed = 1, the same snapshots): the identical drive', async () => {
    const dev = '1c8f5733e381';
    const { summary } = await seedBoard(dev, 1, 'real');
    only(summary);
    connectedDrive = await driveScreen(dev);
    expect(connectedDrive).toContain(ZEROED_SENTENCE);
    expect(connectedDrive).toContain('+0.10 Ah ± 0.07 Ah');
    expect(connectedDrive).toContain('The alternator replaced more than the drive used');
    // Every word of the screen is the same but the board's id.
    expect(connectedDrive.split(dev).join(REAL)).toBe(cloudDrive);
  });

  it('the Trips tab agrees with the drive screen on the cloud-only database', async () => {
    const dev = '1c8f5733e382';
    const { summary } = await seedBoard(dev, null, 'real');
    only(summary);
    const drive = await driveScreen(dev);
    expect(bandOf(drive)).toBe('0.07');
    const id = (await theDrive(dev)).id;
    const { tab, card } = await tripsTab(id);
    // The drive's caveat is the zeroed board's drift sentence, never the unzeroed one.
    expect(tab).toContain(ZEROED_SENTENCE);
    expect(tab).not.toContain(UNZEROED_SENTENCE);
    // The drive's card: the same direction and, under Details, the same net and band as the drive screen.
    expect(card).toContain('Battery gained charge');
    expect(card).not.toContain('No clear gain or loss');
    expect(card).toMatch(/Net charge \+ ?0\.10 Ah ± 0\.07 Ah/);
  });
});

describe('what the zero decision still refuses', () => {
  it('no snapshots and no local flag: unzeroed, as before', async () => {
    const dev = '1c8f5733e383';
    const { summary } = await seedBoard(dev, null, 'none');
    only(summary);
    const text = await driveScreen(dev);
    expect(text).toContain(UNZEROED_SENTENCE);
    expect(text).not.toContain(ZEROED_SENTENCE);
    expect(text).not.toContain('The alternator replaced more than the drive used');
  });

  it('snapshots that say zeroed only AFTER the drive: unzeroed for that drive', async () => {
    const dev = '1c8f5733e384';
    // The real snapshots, each read moved to after the drive's end (the zero itself stamped after it too).
    const after = START_S + 4 * 3600;
    const snaps = FX.calibration.map((c, i) => (c.zeroed === 1
      ? { ...c, read_at: after + i * 60, calibrated_at: after - 60 }
      : c));
    const { summary } = await seedBoard(dev, null, snaps);
    only(summary);
    const text = await driveScreen(dev);
    expect(text).toContain(UNZEROED_SENTENCE);
    expect(text).not.toContain(ZEROED_SENTENCE);
    expect(text).not.toContain('The alternator replaced more than the drive used');
  });

  it('local flag 0 that an older unzeroed read accounts for: the newer snapshots win, zeroed', async () => {
    // A phone that read the board before the zero (its 17:37 or 23:05 Config) and not since.
    const dev = '1c8f5733e385';
    const { summary } = await seedBoard(dev, 0, 'real');
    only(summary);
    const text = await driveScreen(dev);
    expect(text).toContain(ZEROED_SENTENCE);
    expect(text).toContain('+0.10 Ah ± 0.07 Ah');
  });

  it('local flag 0 that no recorded read accounts for: its time cannot be placed, so the wider (unzeroed) side', async () => {
    const dev = '1c8f5733e386';
    const { summary } = await seedBoard(dev, 0, 'zeroed-only');
    only(summary);
    const text = await driveScreen(dev);
    expect(text).toContain(UNZEROED_SENTENCE);
    expect(text).not.toContain(ZEROED_SENTENCE);
    expect(text).not.toContain('The alternator replaced more than the drive used');
  });
});
