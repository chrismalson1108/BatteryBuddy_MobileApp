/**
 * OPEN_WORK E38, ship-gate review 119-1 (wording): the screens that print the unzeroed caveat say a FORCED zero as it was - this
 * monitor was zeroed with the force option, the zero is not trusted - and not "has never been zeroed", with the unzeroed band
 * kept. Luke's v2.2 board 1c8f5733cfae holds a forced zero at 16 C since 2026-11-08 13:00 CST (read_at 1794164412).
 *
 *  - the drive screen (trip/[id]) and the Trips tab, on cfae's real drives: the drives after the forced zero say so; the drive
 *    before it (12:58 CST, with no zero under it) still says "never been zeroed";
 *  - the vehicle screen's "Right now" card, from the fleet's calibration of a forced board.
 *
 * The domain rule is zeroForced.test.ts, the sentences are zeroForcedWording.test.ts; the real rows are
 * fixtures/cfaeForcedZero_1c8f5733cfae_2026-11-11.json (every snapshot, and four drives' logs and starts; no locations).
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
import { FIX, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

const CFAE = require('./fixtures/cfaeForcedZero_1c8f5733cfae_2026-11-11.json') as {
  header: { device: string };
  calibration: Record<string, any>[];
  drives: { startedAt: number; endedAt: number; samples: [number, number, number, number | null, number | null][]; cranks: Record<string, any>[] }[];
};
const REAL = CFAE.header.device;
/** 11-08 12:58 CST (before the forced zero's first read, 13:00), and the 11-10 12:25 CST drive after it. */
const BEFORE_S = 1794164320;
const AFTER_S = 1794335150;
const NOW_S = Math.max(...CFAE.drives.flatMap((d) => d.samples.map((s) => s[0]))) + 600;

const FORCED = 'This monitor was zeroed with the force option';
const NEVER = 'has never been zeroed';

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
/** E46 P1a (A.9 row 26d): the live card's verbatim caveats sit behind "About this reading"; open it as a person would. */
async function withLiveAbout(r: ReactTestRenderer): Promise<ReactTestRenderer> {
  const toggle = r.root.findAll((n) => n.props?.testID === 'vehicle-live-about-toggle' && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null)[0];
  expect(toggle).toBeDefined();
  await act(async () => { toggle.props.onPress(); });
  return r;
}

/** cfae as a phone that never connected to it holds it (devices.zeroed NULL), under `dev`. */
async function seedBoard(dev: string): Promise<void> {
  const vid = `veh-${dev}`;
  const bid = `bat-${dev}`;
  await DB.createVehicle({ id: vid, name: 'Luke v2.2' });
  await DB.createBattery({ id: bid, vehicle_id: vid, device_id: dev, chemistry: 1, rated_cca: 600, rated_ah: 50, installed_at: 1762016400 });
  await DB.upsertDevice({ device_id: dev, vehicle_id: vid, firmware: '0.46.0', hardware: 'V2', transport: 'ble', peripheral_id: `p-${dev}`, last_seen_at: NOW_S, zeroed: null });
  for (const d of CFAE.drives) {
    // eslint-disable-next-line no-await-in-loop
    await DB.insertSamples(dev, d.samples.map(([epochS, volts, amps, tempC, soc]) => ({ epochS, volts, amps, tempC, soc })) as any);
    // eslint-disable-next-line no-await-in-loop
    await DB.insertCranks(dev, { id: bid, startEpoch: null }, d.cranks.map((c) => DB.rowToCrank({ ...c, device_id: dev, battery_id: bid } as CrankRow)));
  }
  await DB.insertCloudCalibrations(CFAE.calibration.map((c) => ({ ...c, device_id: dev })));
  const base = fixtureStore.getState().fleet[0];
  fixtureStore.setState({
    fleet: [{
      ...base,
      vehicle: { ...base.vehicle, id: vid, name: 'Luke v2.2', make: 'Honda', model: 'Civic' },
      battery: { ...base.battery, id: bid, vehicle_id: vid, device_id: dev, chemistry: 1, rated_cca: 600, rated_ah: 50, installed_at: 1762016400 },
      device: { ...base.device, device_id: dev, vehicle_id: vid, firmware: '0.46.0', peripheral_id: `p-${dev}`, zeroed: null },
      soh: null, socState: null, lastSample: null,
    }],
    activeDeviceId: 'none-connected', transport: null, telemetry: null,
  });
}
async function driveOf(dev: string, startedAt: number): Promise<Trip> {
  const trips = deriveTrips(dev, await DB.listSamples(dev, 0, NOW_S), await DB.listCranks(dev, 500, null), { shuntMicroOhm: 100 });
  const t = trips.find((x) => Math.abs(x.startedAt - startedAt) <= 120);
  if (!t) throw new Error(`no drive near ${startedAt} on ${dev}`);
  return t;
}
async function driveScreen(dev: string, startedAt: number): Promise<string> {
  const t = await driveOf(dev, startedAt);
  setParams({ id: `${dev}:${t.startedAt}` });
  const D = require('../src/app/trip/[id]').default;
  const tree = await mount(<D />);
  // E37 (#116): the drive's figures and caveat are under its drop-downs.
  await openVehicleDisclosures(tree);
  await settle();
  return flat(tree);
}
async function press(node: ReactTestInstance, testID: string) {
  const c = node.findAll((n) => n.props?.testID === testID && typeof n.props.onPress === 'function')[0];
  if (!c) throw new Error(`no ${testID}`);
  await act(async () => { c.props.onPress(); });
  await settle();
}
/**
 * The Trips tab with one drive's Details and its caveat open (E47: the caveat that was a card over the list is under
 * each drive's own Details, "About these numbers"): the text of that drive's card.
 */
async function tripsCardText(dev: string, startedAt: number): Promise<string> {
  const t = await driveOf(dev, startedAt);
  clearBoardTripsCache();
  const T = require('../src/app/(tabs)/trips').default;
  const r = await mount(<T />);
  expect(flat(r)).not.toContain('Amp-hours are approximate');
  const card = r.root.findAll((n) => n.props?.trip?.id === t.id && 'bands' in n.props)[0];
  if (!card) throw new Error(`no card for ${t.id}`);
  await press(card, 'trips-drive-details-toggle');
  await press(card, 'trips-drive-caveat-toggle');
  return textOf(card).replace(/\s+/g, ' ');
}

beforeAll(async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(NOW_S * 1000);
  for (const m of ['../src/app/trip/[id]', '../src/app/(tabs)/trips', '../src/app/vehicle/[id]']) require(m);
});
beforeEach(() => { resetFixture(); setParams({}); jest.setSystemTime(NOW_S * 1000); });
afterEach(async () => { await unmountAll(); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

describe('the drive screen and the Trips tab on cfae\'s real drives', () => {
  it('a drive after the forced zero: the forced sentence, the unzeroed band, never "has never been zeroed"', async () => {
    const dev = '1c8f5733f001';
    await seedBoard(dev);
    const text = await driveScreen(dev, AFTER_S);
    expect(text).toContain(FORCED);
    expect(text).toContain('so the zero is not trusted: amps and amp-hours can be out by up to');
    expect(text).not.toContain(NEVER);
    // Still the wider band: not the zeroed board's "Zeroed at 16 °C" drift sentence.
    expect(text).not.toMatch(/Zeroed at \d+ °C/);
  });

  it('the drive before the forced zero, on the same board: nothing was zeroed under it, so "has never been zeroed"', async () => {
    const dev = '1c8f5733f002';
    await seedBoard(dev);
    const text = await driveScreen(dev, BEFORE_S);
    expect(text).toContain(NEVER);
    expect(text).not.toContain(FORCED);
  });

  it('the Trips tab: each drive\'s own caveat - the forced one for a drive after, the plain one for the drive before', async () => {
    // RE-PINNED by E47: the list-level card named the drives each caveat covered ("Drives on ...: ..."); each drive now
    // carries the caveat of the calibration it was measured under, under its own Details.
    const dev = '1c8f5733f003';
    await seedBoard(dev);
    const after = await tripsCardText(dev, AFTER_S);
    expect(after).toContain(FORCED);
    expect(after).not.toContain(NEVER);
    const before = await tripsCardText(dev, BEFORE_S);
    expect(before).toContain(NEVER);
    expect(before).not.toContain(FORCED);
  });
});

let fixtureSeeded = false;
const ensureSeeded = async () => { if (!fixtureSeeded) { await seedDatabase(DB); fixtureSeeded = true; } };

describe('the vehicle screen\'s "Right now" card, from the fleet\'s calibration of a forced board', () => {
  it('a forced zero: the forced sentence beside the live current; a plain unzeroed board still says "never been zeroed"', async () => {
    await ensureSeeded();
    const V = require('../src/app/vehicle/[id]').default;
    const base = (fixtureStore.getState().fleet as any[])[0];
    const withCal = (cal: Record<string, any>) => act(async () => { fixtureStore.setState({ fleet: [{ ...base, chargeInputs: { ...(base.chargeInputs ?? {}), cal } }] }); });
    setParams({ id: FIX.vehicleId });

    await withCal({ deviceId: FIX.deviceId, shuntMicroOhm: 100, zeroed: false, zeroForced: true, zeroTempC: 16, zeroForcedAtS: 1 });
    const forced = flat(await withLiveAbout(await mount(<V />)));
    expect(forced).toContain('Right now');
    expect(forced).toContain(FORCED);
    expect(forced).not.toContain(NEVER);

    await withCal({ deviceId: FIX.deviceId, shuntMicroOhm: 100, zeroed: false });
    const plain = flat(await withLiveAbout(await mount(<V />)));
    expect(plain).toContain(NEVER);
    expect(plain).not.toContain(FORCED);
  });
});

describe('the vehicle screen with no charge inputs in the fleet: the newest snapshot decides, and a forced one is said as it was', () => {
  it('cfae\'s snapshots on the fixture board: the forced sentence, not "never been zeroed" and not the zeroed board\'s drift sentence', async () => {
    await ensureSeeded();
    // The fleet carries no calibration (the fetch failed, say), so the screen falls back to the board's newest Config snapshot.
    const base = (fixtureStore.getState().fleet as any[])[0];
    const { chargeInputs: _dropped, ...noInputs } = base;
    await act(async () => { fixtureStore.setState({ fleet: [{ ...noInputs, device: { ...noInputs.device, zeroed: 1 } }] }); });
    await DB.insertCloudCalibrations(CFAE.calibration.map((c) => ({ ...c, device_id: FIX.deviceId })));
    setParams({ id: FIX.vehicleId });
    const V = require('../src/app/vehicle/[id]').default;
    const text = flat(await withLiveAbout(await mount(<V />)));
    expect(text).toContain('Right now');
    // devices.zeroed is 1 (written from the raw cfg.zeroed), but the newest snapshot's zero is forced: not zeroed, and said so.
    expect(text).toContain(FORCED);
    expect(text).not.toContain(NEVER);
    expect(text).not.toMatch(/Zeroed at \d+ °C; the current channel drifts about/);
  });
});

