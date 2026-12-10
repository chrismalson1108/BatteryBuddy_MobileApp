/**
 * E60 (Chris, 2026-12-09, of two drives - "about 2.2 mi, 2 h 47 min" and "about 3868 ft, 51 min" - "Why are these
 * trips saying so long. Fix these. Not just these, many trips"): the engine really ran that long, the car idled. Both
 * screens now show the time the car moved and say the proven idling beside it (src/domain/driveMotion.ts), through
 * the real database, the real route attribution and the real loaders:
 *   - the 12-09 shape (6 min driving, then parked with the engine on to the end, the board's link held): the Drive
 *     screen's tile reads "Driving 6 min, + 2 h 41 min idling"; the Drives list's card reads "6 min" with
 *     "+ 2 h 41 min idling" under the car's name, and says both in its accessibility label;
 *   - a car that never moved: "Idling 78 min, didn't move" / "78 min" with "Idling, didn't move";
 *   - the same idle with a reconnect inside it (an 'up' with no 'down' - the 12-09 10:39 PM drive's case): nothing
 *     proves the phone stayed with the car, so both screens show the engine-on time, labelled Duration, as before;
 *   - a drive whose end is not settled (the log stops with the engine running) keeps its engine-on time and its
 *     "at least" / "so far", whatever its fixes show: the idle at its end may not be its end;
 *   - the list and the Drive screen give every drive the same time (one rule, the same inputs).
 */
import React from 'react';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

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
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ status: 'granted', canAskAgain: true }),
  getBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  hasServicesEnabledAsync: async () => true,
}));
jest.mock('react-native-maps', () => {
  const R = require('react');
  const MapView = ({ children }: any) => R.createElement('MapView', null, children);
  return {
    __esModule: true, default: MapView,
    Polyline: (p: any) => R.createElement('Polyline', { coordinates: p.coordinates, strokeColor: p.strokeColor }),
    Marker: (p: any) => R.createElement('Marker', { title: p.title, pinColor: p.pinColor }),
    PROVIDER_DEFAULT: null,
  };
});
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import { FIX, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { Stat } from '../src/ui/components';

const NOW = Math.floor(Date.now() / 1000);
type Row = { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null };
/** A working sensor: one LSB of movement every 10 minutes (a flat value for 3 h is a stuck one under B1.6). */
const working = (base: number, s: number) => base + (Math.floor(s / 600) % 2) * 0.0625;

/** The 12-09 shape, its idle proven. */
const tIdled = NOW - 3 * 86400;
/** A car that never moved. */
const tStill = NOW - 2 * 86400;
/** The 12-09 shape with a reconnect inside the idle: not proven. */
const tReconnect = NOW - 1 * 86400;
/** The 12-09 shape, its idle proven, but the newest thing in the log: its end is not settled. */
const tOpen = NOW - 0.5 * 86400;
const IDLED_S = 10_020;   // 2 h 47 min
const STILL_S = 4680;     // 78 min
const LAT = 32.9, LNG = -96.7;

let tree: ReactTestRenderer | null = null;
async function settle() {
  for (let i = 0; i < 12; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function mountDrive(startedAt: number): Promise<ReactTestRenderer> {
  require('expo-router').__params.current = { id: encodeURIComponent(`${FIX.deviceId}:${startedAt}`) };
  const D = require('../src/app/trip/[id]').default;
  await act(async () => { tree = TestRenderer.create(<D />); });
  await settle();
  return tree!;
}
async function mountList(): Promise<ReactTestRenderer> {
  const T = require('../src/app/(tabs)/trips').default;
  await act(async () => { tree = TestRenderer.create(<T />); });
  await settle();
  return tree!;
}
/** The Drive screen's Duration tile (testID trip-summary-stat-duration), as its Stat's props. */
const durationTile = (r: ReactTestRenderer) => {
  const cell = r.root.findAll((n) => n.props?.testID === 'trip-summary-stat-duration' && (n.type as unknown) === 'View')[0];
  const s = cell.findByType(Stat).props;
  return { label: s.label, value: s.value, unit: s.unit, hint: s.hint };
};
/** The Drives list's cards, each as its accessibility label and its header's text. */
const cards = (r: ReactTestRenderer) => r.root.findAll((n) => typeof n.type === 'string' && typeof n.props?.accessibilityLabel === 'string'
  && n.props.accessibilityLabel.startsWith('Drive on '))
  .map((n: ReactTestInstance) => ({ label: n.props.accessibilityLabel as string, text: textOf(n.children as any).replace(/\s+/g, ' ').trim() }));

beforeAll(async () => {
  require('../src/app/trip/[id]');
  require('../src/app/(tabs)/trips');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
  const rows: Row[] = [];
  const charging = (from: number, len: number) => {
    for (let s = 0; s <= len; s += 10) rows.push({ epochS: from + s, volts: 13.9, amps: 4 + (s % 30) / 10, tempC: working(30, s), soc: null });
  };
  const park = (from: number, mins: number) => {
    for (let s = 60; s <= mins * 60; s += 60) rows.push({ epochS: from + s, volts: 12.7, amps: -0.04, tempC: working(30, s), soc: null });
  };
  /** Six minutes north at about 4.5 m/s, a fix every 10 s; then parked where it stopped, a fix near the engine stop. */
  const arrivedAndIdled = async (t: number) => {
    for (let i = 0; i <= 36; i++) await DB.recordLocation(FIX.deviceId, { epochS: t + 10 * i, lat: LAT + i * 0.0004, lng: LNG, accuracyM: 5 });
    const spot = LAT + 36 * 0.0004;
    for (const [dt, dm] of [[1200, 8], [7000, 0], [9950, -5]] as const) {
      await DB.recordLocation(FIX.deviceId, { epochS: t + dt, lat: spot + dm / 111_320, lng: LNG, accuracyM: 10 });
    }
  };

  charging(tIdled, IDLED_S); park(tIdled + IDLED_S, 60);
  await arrivedAndIdled(tIdled);
  await DB.recordLinkEvent(FIX.deviceId, 'up', 'test', tIdled - 40);
  await DB.recordLinkEvent(FIX.deviceId, 'down', 'test', tIdled + IDLED_S + 40);

  charging(tStill, STILL_S); park(tStill + STILL_S, 60);
  for (const [dt, dm] of [[30, 0], [2000, 20], [4600, -10]] as const) {
    await DB.recordLocation(FIX.deviceId, { epochS: tStill + dt, lat: LAT + 0.5 + dm / 111_320, lng: LNG, accuracyM: 10 });
  }
  await DB.recordLinkEvent(FIX.deviceId, 'up', 'test', tStill - 30);
  await DB.recordLinkEvent(FIX.deviceId, 'down', 'test', tStill + STILL_S + 30);

  charging(tReconnect, IDLED_S); park(tReconnect + IDLED_S, 60);
  await arrivedAndIdled(tReconnect);
  await DB.recordLinkEvent(FIX.deviceId, 'up', 'test', tReconnect - 40);
  await DB.recordLinkEvent(FIX.deviceId, 'up', 'reconnected, no down recorded', tReconnect + 6000);
  await DB.recordLinkEvent(FIX.deviceId, 'down', 'test', tReconnect + IDLED_S + 40);

  charging(tOpen, IDLED_S);
  await arrivedAndIdled(tOpen);
  await DB.recordLinkEvent(FIX.deviceId, 'up', 'test', tOpen - 40);

  await DB.insertSamples(FIX.deviceId, rows as any);
}, 180_000);

beforeEach(() => {
  resetFixture();
  require('../src/lib/tripsData').clearBoardTripsCache();
});

afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
});

afterAll(() => { jest.useRealTimers(); });

describe('E60: the Drive screen shows the time the car moved, and its idling', () => {
  it('the 12-09 shape: Driving 6 min, + 2 h 41 min idling', async () => {
    expect(durationTile(await mountDrive(tIdled))).toEqual({ label: 'Driving', value: '6', unit: 'min', hint: '+ 2 h 41 min idling' });
  });

  it("a car that never moved: Idling 78 min, didn't move", async () => {
    expect(durationTile(await mountDrive(tStill))).toEqual({ label: 'Idling', value: '78', unit: 'min', hint: "didn't move" });
  });

  it('a reconnect inside the idle proves nothing: the engine-on time, labelled Duration, as before', async () => {
    expect(durationTile(await mountDrive(tReconnect))).toEqual({ label: 'Duration', value: '2 h 47', unit: 'min', hint: undefined });
  });

  it('a drive whose end is not settled keeps its engine-on time and its own words, proven idle or not', async () => {
    const tile = durationTile(await mountDrive(tOpen));
    expect(tile.label).toBe('Duration');
    expect(`${tile.value} ${tile.unit}`).toBe('2 h 47 min');
    expect(tile.hint ?? '').not.toMatch(/idl/i);
  });
});

describe('E60: the Drives list says the same', () => {
  it('each card: the time shown, the idling under the name, both in its label - the Drive screen\'s times above', async () => {
    const r = await mountList();
    const got = cards(r);
    const idled = got.find((c) => c.text.includes('+ 2 h 41 min idling'));
    expect(idled).toBeDefined();
    expect(idled!.text).toMatch(/ 6 min /);
    expect(idled!.text).not.toContain('2 h 47 min');
    expect(idled!.label).toMatch(/, 6 min driving, plus 2 h 41 min idling$/);

    const still = got.find((c) => c.text.includes("Idling, didn't move"));
    expect(still).toBeDefined();
    expect(still!.text).toContain('78 min');
    expect(still!.label).toMatch(/, 78 min idling, the car didn't move$/);

    // The unproven one and the unsettled one: the engine-on time and nothing else, exactly as before E60.
    const plain = got.filter((c) => !/idling/i.test(c.text) && !/idling/i.test(c.label));
    expect(plain).toHaveLength(2);
    for (const c of plain) expect(c.text).toContain('2 h 47 min');
    expect(plain.find((c) => /, 2 h 47 min$/.test(c.label))).toBeDefined();
    expect(got).toHaveLength(4);
  });
});
