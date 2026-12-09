/**
 * B5.4 UI-FIXES, actually rendered: each screen state the Simulator check (artifacts/ui/REPORT.md) found wrong,
 * rebuilt on synthetic rows with the shape of the real case, asserting the sentence whose presence or absence IS
 * the fix. Every scenario has its own board id, so the rows of one cannot change another.
 *
 *   - D9  rest detail: a stuck sensor's 19.625 °C is never printed as "at 20 °C";
 *   - D11 trips list: the offset caveat's "current temperature" only from a current, valid newest row;
 *   - D6  vehicle crank card: no temperature inside an interleaved window, no R and no current inside the ground
 *         test, R and the current with their tiers otherwise; crank detail marks a ground-test start's current;
 *   - D10 crank detail: no "the starter turned" caveat on a "Not a start" fault event;
 *   - D4  vehicle resting card: the rest the rest detail shows, when the last sample is 23 h old (and a rest
 *         longer than a day);
 *   - D5  "Why N %": "check", not a green "ok", beside a cranking voltage below the floor;
 *   - D2  SoH methods: the monitor's 7.2 V figure withheld with its reason, the board's dV/dI with its tier;
 *   - D1/D3 coulomb row: the true reason, both counts;
 *   - D7  parked draw: a closed park judged on its own time ("overlaps a ground-wiring test"), its amp-hours
 *         labelled "not a judged draw";
 *   - D8  terminal-voltage chart: shown from the raw hours of the last 14 days, and captioned;
 *   - alerts: the empty state says what was checked and when;
 *   - fleet card: a withheld charge's reason said once.
 *
 * A smoke test like screens.smoke.test.tsx: the router, the radio and the cloud are mocked.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(60_000);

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

import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';
import * as DB from '../src/db';
import { CFlag, Chemistry } from '../src/device/contract';
import { computeSoh, cdrTempFactor, expectedNewResistance } from '../src/domain/sohEstimation';
import { FIX, FIXTURE_CRANKS, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { fakeRawState } from '../test-utils/fakeTransport';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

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
  const r = tree as ReactTestRenderer | null;
  if (r) mounted.add(r);
  await settle();
  if (r) { await openVehicleDisclosures(r); await settle(); }
  const json = r ? r.toJSON() : null;
  expect(json).not.toBeNull();
  return textOf(json).replace(/\s+/g, ' ');
}

const ROUTES = [
  '../src/app/vehicle/[id]', '../src/app/rest/[id]', '../src/app/crank/[id]', '../src/app/(tabs)/trips',
  '../src/app/(tabs)/alerts', '../src/app/(tabs)/index', '../src/app/history/[id]', '../src/app/trip/[id]',
];

const NOW = Math.floor(Date.now() / 1000);
const H = 3600;
/** A working sensor: one LSB of movement every 10 minutes (a flat value for 3 h is a stuck one under B1.6). */
const working = (base: number, s: number) => base + (Math.floor(s / 600) % 2) * 0.0625;
type Row = { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null };

/** A vehicle of its own: rows in SQLite, and a fleet summary the screens read (the default fixture's, re-keyed). */
async function addVehicle(dev: string, over: Record<string, unknown> = {}): Promise<{ vid: string; summary: any }> {
  const vid = `veh-${dev}`;
  const bid = `bat-${dev}`;
  const base = fixtureStore.getState().fleet[0];
  await DB.createVehicle({ id: vid, name: `Car ${dev}` });
  await DB.createBattery({ id: bid, vehicle_id: vid, device_id: dev, chemistry: Chemistry.Flooded, rated_cca: 640, rated_ah: 50, installed_at: NOW - 200 * 86400 });
  await DB.upsertDevice({ device_id: dev, vehicle_id: vid, firmware: '0.33.0', hardware: 'V2', transport: 'ble', peripheral_id: `p-${dev}`, last_seen_at: NOW, zeroed: 0 });
  const summary = {
    ...base,
    vehicle: { ...base.vehicle, id: vid, name: `Car ${dev}` },
    battery: { ...base.battery, id: bid, vehicle_id: vid, device_id: dev, rated_cca: 640, rated_ah: 50 },
    device: { ...base.device, device_id: dev, vehicle_id: vid, firmware: '0.33.0', peripheral_id: `p-${dev}` },
    soh: null, socState: null, lastSample: null,
    ...over,
  };
  return { vid, summary };
}
/** Show only this vehicle, not connected (the fixture's live board is another device). */
function only(summary: any, extra: Record<string, unknown> = {}) {
  fixtureStore.setState({ fleet: [summary], activeDeviceId: FIX.deviceId, ...extra });
}
const crankAt = (seq: number, epochS: number, over: Record<string, unknown> = {}) => ({
  ...FIXTURE_CRANKS[1], seq, epochS, vRest: 12.6, vMin: 8.4, iPeak: -820, iAtVmin: -800, rInt: 0.00525, tempC: 39,
  flags: CFlag.TEMP_VALID, ...over,
});
const owner = (dev: string, kind: string, from_s: number, to_s: number | null) => ({
  id: `${dev}:${kind}:${from_s}`, device_id: dev, kind, from_s, to_s, source: 'owner', detector: null, detector_version: null,
  params: null, note: 'B5.4 test', retracted_at: null, created_at: NOW, updated_at: NOW,
}) as any;

beforeAll(async () => {
  for (const m of ROUTES) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);
beforeEach(() => { resetFixture(); setParams({}); });
afterEach(async () => { await unmountAll(); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

/* ------------------------------------------------------------------ D9 */

describe('D9: the rest detail never prints a stuck sensor\'s temperature as measured', () => {
  it('a rest at a frozen 19.625 °C: "temperature not measured", never "at 20 °C"', async () => {
    const dev = 'b54rest00001';
    const { summary } = await addVehicle(dev);
    const t0 = NOW - 20 * H;
    const rows: Row[] = [];
    for (let s = 0; s <= 30 * 60; s += 30) rows.push({ epochS: t0 + s, volts: 14.1, amps: 20, tempC: working(25, s), soc: null });
    for (let s = 60; s <= 15 * H; s += 60) rows.push({ epochS: t0 + 30 * 60 + s, volts: 12.6 + 0.15 * Math.exp(-s / (3 * H)), amps: -0.03, tempC: 19.625, soc: null });
    await DB.insertSamples(dev, rows as any);
    only(summary);
    const { loadRestsQualified } = require('../src/lib/restsData');
    const q = await loadRestsQualified(dev, { chemistry: Chemistry.Flooded });
    const rest = q.rests[q.rests.length - 1];
    expect(rest.best).not.toBeNull();
    expect(rest.best.tempValid).toBe(false);
    setParams({ id: `${dev}:${rest.id}`, at: String(rest.best.atS) });
    const R = require('../src/app/rest/[id]').default;
    const text = await render(<R />);
    expect(text).toContain('temperature not measured');
    expect(text).not.toMatch(/\b(19|20) °C/);
  });
});

/* ------------------------------------------------------------------ D11 */

describe('D11: the trips list quotes "the current temperature" only from a current, valid reading', () => {
  const drive = (rows: Row[], t: number, temp: (s: number) => number | null) => {
    for (let s = 0; s <= 10 * 60; s += 10) rows.push({ epochS: t + s, volts: 14.1, amps: 15, tempC: temp(s), soc: null });
  };
  const Trips = () => require('../src/app/(tabs)/trips').default;

  it('control: a fresh, valid newest row is the current temperature', async () => {
    const dev = 'b54trip00001';
    const { summary } = await addVehicle(dev);
    const rows: Row[] = [];
    drive(rows, NOW - 2 * H, (s) => working(25, s));
    for (let s = 60; NOW - 2 * H + 600 + s <= NOW - 60; s += 60) rows.push({ epochS: NOW - 2 * H + 600 + s, volts: 12.62, amps: -0.04, tempC: working(25, s), soc: null });
    await DB.insertSamples(dev, rows as any);
    only(summary);
    const T = Trips();
    const text = await render(<T />);
    expect(text).toMatch(/either way at the current temperature \(25 °C\)/);
  });

  it('733a: the newest rows are a stuck sensor - the unknown-temperature band, not the last good reading', async () => {
    const dev = 'b54trip00002';
    const { summary } = await addVehicle(dev);
    const rows: Row[] = [];
    drive(rows, NOW - 8 * H, () => 19.625);
    for (let s = 60; NOW - 8 * H + 600 + s <= NOW - 60; s += 60) rows.push({ epochS: NOW - 8 * H + 600 + s, volts: 12.62, amps: -0.04, tempC: 19.625, soc: null });
    // An older working reading the old code walked back to.
    rows.push({ epochS: NOW - 9 * H, volts: 12.6, amps: -0.04, tempC: 25, soc: null });
    await DB.insertSamples(dev, rows as any);
    only(summary);
    const T = Trips();
    const text = await render(<T />);
    expect(text).toMatch(/either way at an unknown board temperature/);
    expect(text).not.toMatch(/at the current temperature \(/);
  });

  it('the Falcon: a log that ended weeks ago - the unknown-temperature band', async () => {
    const dev = 'b54trip00003';
    const { summary } = await addVehicle(dev);
    const rows: Row[] = [];
    const t = NOW - 19 * 86400;
    drive(rows, t, (s) => working(30, s));
    for (let s = 60; s <= 2 * H; s += 60) rows.push({ epochS: t + 600 + s, volts: 12.62, amps: -0.04, tempC: working(30, s), soc: null });
    await DB.insertSamples(dev, rows as any);
    only(summary);
    const T = Trips();
    const text = await render(<T />);
    expect(text).toMatch(/either way at an unknown board temperature/);
    expect(text).not.toContain('(30 °C)');
  });
});

/* ------------------------------------------------------------------ D6, D10 */

describe('D6: the vehicle crank card follows the crank screen\'s rules; D10: no no-start caveat on a fault', () => {
  const V = () => require('../src/app/vehicle/[id]').default;
  const C = () => require('../src/app/crank/[id]').default;

  it('a start inside an interleaved window: no "39 °C" on the card, its current (excluded there too) not printed, and no R from it', async () => {
    const dev = 'b54crnk00001';
    const { vid, summary } = await addVehicle(dev);
    const at = NOW - 2 * H;
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, at)] as any);
    await DB.upsertAnnotation(owner(dev, 'INTERLEAVED', at - 600, at + 600));
    only(summary);
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toMatch(/temperature not a measurement · \d+ ms crank/);
    expect(text).not.toContain('39 °C');
    // INTERLEAVED excludes current as well as temperature (DQ_POLICY), but not crank R. RE-PINNED (B5.4 review
    // round 1): R = dV/dI divides by that current, so the card withholds R too and says why (crankRRefusal);
    // the builder's pin showed "Resistance 5.x mΩ Estimated" beside "not a measurement" - the contradiction.
    expect(text).toMatch(/Peak draw — A not a measurement \(interleaved log streams window\) Resistance — mΩ current not a measurement \(interleaved log streams window\)/);
    expect(text).not.toMatch(/Resistance 5\.\d mΩ/);
    // The crank screen and the history list follow the same rule.
    setParams({ id: `${dev}:1` });
    fixtureStore.setState({ transport: null });
    const Cs = C();
    const detail = await render(<Cs />);
    // RE-PINNED by B5.5 (m2, the Simulator check attempt 3; withheld direction): the formula printed this start's
    // "800 A" while the stats beside it call that current "not a measurement"; the excluded current is now "—".
    expect(detail).toMatch(/R = ΔV \/ ΔI = 4\.200 V ÷ — = —/);
    expect(detail).toContain('No resistance from this start: R divides by the current, and its current is not a measurement inside the interleaved log streams window.');
    expect(detail).toContain('not from a start whose current is not a measurement');
    setParams({ id: vid });
    const Hs = require('../src/app/history/[id]').default;
    const list = await render(<Hs />);
    expect(list).toMatch(/820 A \(current not a measurement here\) · temperature not a measurement — current not a measurement \(interleaved log streams window\)/);
  });

  it('a ground-test start: the card shows no R and no current, and says why; the crank screen marks the current', async () => {
    const dev = 'b54crnk00002';
    const { vid, summary } = await addVehicle(dev);
    const at = NOW - 3 * H;
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, at, { tempC: 22 })] as any);
    await DB.upsertAnnotation(owner(dev, 'GROUND_TEST', at - 3600, at + 3600));
    only(summary);
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toMatch(/Peak draw — A not a measurement \(ground test window\) Resistance — mΩ ground test window/);
    setParams({ id: `${dev}:1` });
    fixtureStore.setState({ transport: null });
    const Cs = C();
    const detail = await render(<Cs />);
    expect(detail).toMatch(/Peak draw 820 A not a measurement \(ground test window\)/);
    expect(detail).toMatch(/At the dip 800 A not a measurement \(ground test window\)/);
    // The history list says the same of the current (and prints no R for it).
    setParams({ id: vid });
    const Hs = require('../src/app/history/[id]').default;
    const list = await render(<Hs />);
    expect(list).toMatch(/dipped to 8\.40 V · 820 A \(current not a measurement here\) · 22 °C · ground test window —/);
  });

  it('review round 2: with the data-quality marks unread, the history list marks the current "not graded" as the card does', async () => {
    setParams({ id: FIX.vehicleId });
    const Hs = require('../src/app/history/[id]').default;
    const before = await render(<Hs />);
    expect(before).not.toContain('not graded');
    const th = require('../src/lib/tempHealth');
    const fail = jest.spyOn(th, 'markCrankContext').mockImplementation(async () => { throw new Error('B54fix2 test: no marks'); });
    try {
      const text = await render(<Hs />);
      // Every start's amps carry the mark; none prints bare.
      const amps = text.match(/· \d+ A( \([^)]*\))?/g) ?? [];
      expect(amps.length).toBeGreaterThan(0);
      for (const a of amps) expect(a).toMatch(/A \(not graded: data-quality marks unread\)$/);
    } finally { fail.mockRestore(); }
  });

  it('the history list gives an ordinary start\'s R its tier', async () => {
    setParams({ id: FIX.vehicleId });
    const Hs = require('../src/app/history/[id]').default;
    const list = await render(<Hs />);
    // Chris, 2026-10-22: the crank screens take the shunt at face value - the caveat is hidden (crankShown.SHOW_SHUNT_CAVEAT); the tier itself is unchanged.
    expect(list).toMatch(/dipped to 9\.90 V · 560 A 5\.0 mΩ/);
    expect(list).not.toContain('shunt value has not been checked');
  });

  it('a record that was never a start stays out of the start list and its count until asked for; nothing is deleted', async () => {
    const dev = 'b54crnk00099';
    const { vid, summary } = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [
      crankAt(1, NOW - 6 * H),
      crankAt(2, NOW - 5 * H),
      crankAt(3, NOW - 4 * H, { vMin: 11.8, iPeak: 1200, iAtVmin: 1200, flags: CFlag.TEMP_VALID | CFlag.NO_START | CFlag.CURRENT_CLIPPED }),
      crankAt(4, NOW - 3 * H, { vMin: 0, iPeak: -40, iAtVmin: -40 }),
    ] as any);
    only(summary);
    setParams({ id: vid });
    const Hs = require('../src/app/history/[id]').default;
    await unmountAll();
    let tree: ReactTestRenderer | null = null;
    await act(async () => { tree = TestRenderer.create(<Hs />); });
    mounted.add(tree as unknown as ReactTestRenderer);
    await settle();
    const closed = textOf((tree as unknown as ReactTestRenderer).toJSON()).replace(/\s+/g, ' ');
    expect(closed).toContain('2 recorded starts');
    expect(closed).toContain('2 records that were not a start');
    expect(closed).not.toContain('Not a start - a monitor fault');
    expect(closed).not.toContain('dipped to 0.00 V');

    const opened = await render(<Hs />);
    expect(opened).toContain('2 recorded starts');
    expect(opened).toContain('Not a start - a monitor fault');
    expect(opened).toContain('dipped to 0.00 V');
    expect(opened).toContain('No resistance or health figure uses these.');
    expect((await DB.listCranks(dev, 100)).map((c) => c.seq).sort()).toEqual([1, 2, 3, 4]);
  });

  it('a start list with no fault in it has no toggle for one', async () => {
    const dev = 'b54crnk00098';
    const { vid, summary } = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, NOW - 6 * H)] as any);
    only(summary);
    setParams({ id: vid });
    const Hs = require('../src/app/history/[id]').default;
    const text = await render(<Hs />);
    expect(text).toContain('1 recorded start');
    expect(text).not.toContain('not a start');
  });

  it('D10: a "Not a start" fault with NO_START set: no "the starter turned but the engine did not catch"', async () => {
    const dev = 'b54crnk00003';
    const { summary } = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, NOW - 4 * H, { iPeak: 310, iAtVmin: 300, flags: CFlag.TEMP_VALID | CFlag.NO_START, tCatchMs: null })] as any);
    only(summary);
    setParams({ id: `${dev}:1` });
    fixtureStore.setState({ transport: null });
    const Cs = C();
    const text = await render(<Cs />);
    expect(text).toContain('Not a start');
    expect(text).not.toContain('The starter turned but the engine did not catch');
    // With another caveat present the card is drawn, and still says no "starter turned" of a fault event.
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(2, NOW - 3 * H, { iPeak: 310, iAtVmin: 300, flags: CFlag.TEMP_VALID | CFlag.NO_START | CFlag.REST_UNCERTAIN, tCatchMs: null })] as any);
    setParams({ id: `${dev}:2` });
    const Cs2 = C();
    const text2 = await render(<Cs2 />);
    expect(text2).toContain('Caveats on this reading');
    expect(text2).toContain('The battery had not been at rest long before this start');
    expect(text2).not.toContain('The starter turned but the engine did not catch');
  });
});

/* ------------------------------------------------------------------ D4 */

describe('D4: the vehicle resting card shows the rest the rest detail shows, whatever the wall clock', () => {
  const V = () => require('../src/app/vehicle/[id]').default;
  const rest = (dev: string, stopS: number, hours: number): Row[] => {
    const rows: Row[] = [];
    for (let s = 0; s <= 30 * 60; s += 30) rows.push({ epochS: stopS - 30 * 60 + s, volts: 14.1, amps: 20, tempC: working(22, s), soc: null });
    for (let s = 60; s <= hours * H; s += 60) rows.push({ epochS: stopS + s, volts: 12.58 + 0.15 * Math.exp(-s / (3 * H)), amps: -0.03, tempC: working(20, s), soc: null });
    return rows;
  };
  it('the last sample 23 h old: a 17 h rest, not "1.0 h" and "no quiet logged readings"', async () => {
    const dev = 'b54rest00002';
    const { vid, summary } = await addVehicle(dev);
    await DB.insertSamples(dev, rest(dev, NOW - 40 * H, 17) as any);
    only(summary);
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toMatch(/Resting voltage [\d.]+ V · [^·]+ · [^·]+ See all Latest 12\.\d{3} V/);
    expect(text).toMatch(/1[67]\.\d h after engine stop/);
    expect(text).not.toMatch(/Rested [01]\.\d h/);
    expect(text).not.toContain('this phone holds no quiet logged readings for this rest');
  });
  it('a rest longer than a day: counted from the drive before it, not from the window\'s edge', async () => {
    const dev = 'b54rest00003';
    const { vid, summary } = await addVehicle(dev);
    await DB.insertSamples(dev, rest(dev, NOW - 53 * H, 30) as any);
    only(summary);
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toMatch(/(29|30)\.\d h after engine stop/);
  });
});

/* ------------------------------------------------------------------ D5, D2, D1/D3 */

describe('D5 / D2 / D1-D3 on the vehicle screen', () => {
  const V = () => require('../src/app/vehicle/[id]').default;
  const restedLow = () => Array.from({ length: 10 }, (_, i) => {
    const r = (expectedNewResistance(625) / 0.64) * cdrTempFactor(30);
    return {
      seq: 10 - i, uptimeMs: 0, epochS: NOW - (10 - i) * 86400, vRest: 12.6, vMin: 7.65, iPeak: -800, iAtVmin: -(12.6 - 7.65) / r,
      durationMs: 600, rInt: r, ccaEst: 0, tempC: 30, sampleCount: 0, flags: 0x04, bucketMs: null, prePoints: 0, vMax: null, iMax: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, restClass: 'rested' as const, captureRev: 3,
    };
  });

  // E46 D1: the factor now judges isWeakCrank's sustained voltage (crankVerdictOf), not the 7.65 V inrush dip, so the
  // reported failure here is a weak sustained start; D5's subject, "check" and never "ok" beside it, is unchanged.
  it('D5: "check", not a green "ok", beside "averaged 9.20 V ... — below the 9.6 V floor"', async () => {
    const s = computeSoh({ cranks: restedLow(), ratedCca: 625, chemistry: Chemistry.Flooded, now: NOW,
      crankVerdictOf: () => ({ weak: true, sustained: 9.2 }) });
    expect(s.q).not.toBeNull();
    const base = fixtureStore.getState().fleet[0];
    fixtureStore.setState({ fleet: [{ ...base, soh: s }] });
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toMatch(/Cranking voltage weakest start in the last 45 days averaged 9\.20 V once the starter was turning — below the 9\.6 V floor check/);
    expect(text).not.toMatch(/below the 9\.6 V floor ok/);
  });

  it('D2: the monitor\'s 7.2 V figure is withheld with its reason; the board\'s dV/dI carries its tier', async () => {
    setParams({ id: FIX.vehicleId });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toMatch(/Monitor’s "current to reach 7\.2 V", against the rating — Not shown: the monitor's inrush figure is not a CCA/);
    expect(text).not.toMatch(/against the rating 100\.0%/);
    expect(text).toMatch(/Board’s dV\/dI \(subtracts the pre-crank current\) · Estimated 4\.90 mΩ/);
    // D6: the card's R and peak current with their tiers on an ordinary start (the fixture's newest, #3).
    // Review round 1: R's hint gives its reason as well as its tier, as the peak current's does.
    // Chris, 2026-10-22: the crank screens take the shunt at face value - the caveat is hidden (crankShown.SHOW_SHUNT_CAVEAT); the tier itself is unchanged.
    expect(text).toMatch(/Peak draw 560 A Resistance 5\.0 mΩ/);
  });

  it('D1/D3: the board logged a count and nothing is live - each count\'s true reason, never "has not rested long enough"', async () => {
    const dev = 'b54coul00001';
    const { vid, summary } = await addVehicle(dev);
    const rows: Row[] = [];
    for (let s = 0; s <= 2 * H; s += 60) rows.push({ epochS: NOW - 3 * H + s, volts: 12.6, amps: -0.03, tempC: working(20, s), soc: 0.8 });
    await DB.insertSamples(dev, rows as any);
    only({ ...summary, lastSample: { epoch_s: NOW - H, volts: 12.6, amps: -0.03, temp_c: 20, soc: 0.8 } });
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toMatch(/Coulomb counting \(monitor\) Not shown: this monitor's firmware does not report how its logged count was anchored/);
    expect(text).toMatch(/Coulomb counting \(phone\) — Not shown: the phone's own count has no anchor yet/);
    expect(text).not.toContain('has not rested long enough');
  });
});

/* ------------------------------------------------------------------ D7, D8 */

describe('D7 (E52: no parked-draw card any more); D8: the last 14 days are on the voltage chart', () => {
  const V = () => require('../src/app/vehicle/[id]').default;

  // RE-PINNED by E52 (OPEN_WORK.md, Chris 2026-12-05): D7 judged this closed park on its own time and printed "Not judged:
  // this park overlaps a ground-wiring test" with its amp-hours "not a judged draw". The card is gone - the parked
  // current cannot be measured - so the same park, read and annotation now print no park figure at all.
  it('D7 / E52: a closed 17.5 h park under a ground test prints no parked-draw card, figure or amp-hours', async () => {
    const dev = 'b54park00001';
    const { vid, summary } = await addVehicle(dev);
    const L = 17.5 * H;
    const end = NOW - 3 * H;
    const rows: Row[] = [];
    for (let s = 0; s <= 30 * 60; s += 60) rows.push({ epochS: end - L - 30 * 60 + s, volts: 14.1, amps: 15, tempC: working(22, s), soc: null });
    for (let s = 300; s < L; s += 600) rows.push({ epochS: end - L + s, volts: 12.6, amps: -0.05, tempC: working(20, s), soc: null });
    for (let s = 0; s <= 20 * 60; s += 60) rows.push({ epochS: end + s, volts: 14.1, amps: 15, tempC: working(22, s), soc: null });
    await DB.insertSamples(dev, rows as any);
    await DB.recordEstimatorState(dev, fakeRawState({
      parkSeconds: L, parkAs: -0.19 * L, parkRestAs: -0.19 * (L - 600), parkRestSeconds: L - 600, parkOpen: false, parkRestIsNet: true,
    }) as any, end + 600);
    await DB.upsertAnnotation(owner(dev, 'GROUND_TEST', end - L - 3600, end - L + 4 * H));
    only(summary);
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).not.toMatch(/Parked current|this park overlaps|when this park happened|not a judged draw|Taken out|Parked 17\.5 h/);
    // The screen still rendered the vehicle (the control that the assertions above read a real page).
    expect(text).toContain('Technical details');
  });

  it('D8: with only raw readings from the last days, the hourly chart is drawn and captioned', async () => {
    const dev = 'b54trnd00001';
    const { vid, summary } = await addVehicle(dev);
    const rows: Row[] = [];
    for (let s = 0; s <= 3 * 86400; s += 300) rows.push({ epochS: NOW - 3 * 86400 - H + s, volts: 12.5 + (s % 7200 === 0 ? 1.6 : 0), amps: -0.03, tempC: working(20, s), soc: null });
    await DB.insertSamples(dev, rows as any);
    only(summary);
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toContain('Terminal voltage, hourly average');
    expect(text).toContain('Hours from the last 30 days are averaged on this phone from the raw readings');
  });
});

/* ------------------------------------------------------------------ alerts, fleet card */

describe('alerts empty state, and the fleet card\'s charge reason', () => {
  it('no alert pass yet: "No open alerts" and "Not checked yet", never "within its normal range"', async () => {
    // RE-PINNED (B5.4 review round 1): "No alerts raised" was untrue when an alert was raised and then
    // acknowledged or snoozed - the default list hides those.
    const A = require('../src/app/(tabs)/alerts').default;
    let text = await render(<A />);
    expect(text).toContain('No open alerts');
    expect(text).not.toContain('No alerts raised');
    expect(text).toContain('Not checked yet since the app opened');
    expect(text).not.toContain('within its normal range');
    fixtureStore.setState({ alertsCheckedAt: Date.now() - 5 * 60_000 });
    text = await render(<A />);
    expect(text).toContain('Last checked 5 min ago');
    expect(text).not.toContain('within its normal range');
  });

  it('a charge withheld for an unmeasured temperature says so once, not twice', async () => {
    const base = fixtureStore.getState().fleet[0];
    fixtureStore.setState({
      fleet: [{ ...base, socState: null, tempValid: false, lastSample: { epoch_s: NOW - 120, volts: 12.6, amps: -0.04, temp_c: 19.625, soc: null } }],
      activeDeviceId: null,
    });
    const I = require('../src/app/(tabs)/index').default;
    const text = await render(<I />);
    expect(text).toContain('Withheld · the temperature was not measured');
    expect(text).not.toContain('not computed (temperature not measured)');
  });
});

/* ------------------------------------------------------------------ B5.4 review round 1 */

describe('review round 1: the methods panels refuse the resistance the crank card refuses; Arrhenius hidden (D14, reversed 2026-10-22)', () => {
  const V = () => require('../src/app/vehicle/[id]').default;
  /** The SoH panel through the end of the temperature panel. */
  const panels = (text: string) => {
    const a = text.indexOf('State of health ');
    const b = text.indexOf('so no curve is applied to it.');
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThan(a);
    // E46 P1a (A.9 row 7, spec A.5): the charge chart's About opens with the legend's tier mapping ("Measured directly
    // means the Confirmed or Good tier; ..."), which sits between the gauge and the panels and gives no figure a tier.
    const { SOC_ABOUT_LEAD } = require('../src/ui/vehicle/HistoryCard');
    return text.slice(a, b).split(SOC_ABOUT_LEAD).join(' ');
  };
  const TIER_WORD = /\b(Confirmed|Good|Estimated|Rough)\b/;

  it('the newest crank inside the ground test: no tier word in either panel, every mΩ withheld with the window', async () => {
    const dev = 'b54meth00001';
    const { vid, summary } = await addVehicle(dev);
    const at = NOW - 3 * H;
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, at, { tempC: 22 })] as any);
    await DB.upsertAnnotation(owner(dev, 'GROUND_TEST', at - 3600, at + 3600));
    only(summary);
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    const p = panels(text);
    expect(p).not.toMatch(TIER_WORD);
    expect(p).toContain('Temperature normalisation');
    expect(p).toContain('Not shown: this start falls in a window excluded for crank resistance (ground test)');
    expect(p).toContain('Not shown: this start\'s resistance is not a measurement (ground test window)');
    expect(p).not.toMatch(/CDR piecewise gains · Estimated/);
    expect(text).toContain('The newest crank\'s resistance is not a measurement (ground test window), so no curve is applied to it.');
  });

  it('the newest crank NO_START: no tier word in either panel, beside a card that says "no start"', async () => {
    const dev = 'b54meth00002';
    const { vid, summary } = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, NOW - 3 * H, { tempC: 30, flags: CFlag.TEMP_VALID | CFlag.NO_START })] as any);
    only(summary);
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toMatch(/Resistance — mΩ no start/);
    const p = panels(text);
    expect(p).not.toMatch(TIER_WORD);
    expect(p).not.toMatch(/≈?\d+% · Rough/);
    expect(p).toContain('Not shown: this start\'s resistance is not a measurement (no start)');
    expect(p).not.toMatch(/Board’s dV\/dI \(subtracts the pre-crank current\) · Estimated/);
  });

  it('control (Chris, 2026-10-22, reverses D14\'s "show both"): a sound newest crank keeps its tiers, and Arrhenius is hidden from both panels', async () => {
    const dev = 'b54meth00003';
    const { vid, summary } = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, NOW - 3 * H, { tempC: 30 })] as any);
    only(summary);
    setParams({ id: vid });
    const Vs = V();
    const text = await render(<Vs />);
    expect(text).toMatch(/Board’s dV\/dI \(subtracts the pre-crank current\) · Estimated 5\.25 mΩ/);
    // RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0): the primary row is now linear health ("Health vs 2.268/CCA");
    // on this rated-basis start (83 % as the ratio, 51 % linear) its range is wider than the Rough bar, so it is
    // withheld with that reason, while the implied-CCA ratio row keeps its Rough figure. Chris to decide (E8).
    expect(text).toMatch(/Health vs 2\.268\/CCA rule of thumb Not shown: the range is wider than the Rough bar\./);
    expect(text).toMatch(/Cranking amps implied, against the rating · Rough/);
    expect(text).toMatch(/CDR piecewise gains · Estimated/);
    // Chris, 2026-10-22: the case against Arrhenius is one-sided, so neither panel shows its row any more -
    // vehicle/[id].tsx filters it out of sohMethods/tempMethods before MethodComparison renders (the row
    // itself is still built: methodsSoh.test.ts and tempMethods.test.ts pin that it stays computed).
    expect(text).not.toContain('Arrhenius');
    expect(text).not.toMatch(/rejected by this battery's data/);
    expect(text).not.toContain('the temperature panel sets the two curves side by side');
    expect(text).toContain('Measured at 30 °C.');
  });
});

describe('review round 2 (D14): MethodComparison shows a rejected method\'s untiered number only when its own qualifier is withheld', () => {
  it('shownForComparison / fmt / labelWithTier / withheldText', () => {
    const M = require('../src/ui/MethodComparison');
    const { tempMethods } = require('../src/domain/methodsSoh');
    const a = tempMethods({ r0Raw: 0.0055, tempC: 40 }).find((r: any) => r.id === 'temp-arrhenius');
    expect(M.shownForComparison(a)).toMatch(/13\.7 %/);
    expect(M.fmt(a)).toBe('7.00 mΩ');
    expect(M.labelWithTier(a)).toBe(a.label);
    expect(M.withheldText(a)).toBeNull();
    expect(M.comparisonOnlyText(a)).toBe('Shown for comparison, not used: rejected by this battery\'s data (D14); with its own crank-to-crank scatter (13.7 %) the range is wider than the Rough bar, so it has no tier.');
    // A tiered row never takes the path, even if the marker were set; a refused one never sets it ('—').
    const cdr = tempMethods({ r0Raw: 0.0055, tempC: 40 }).find((r: any) => r.id === 'temp-cdr');
    expect(M.shownForComparison({ ...cdr, comparisonOnly: 'x' })).toBeNull();
    const ref = tempMethods({ r0Raw: 0.0055, tempC: 40, rRefused: 'no start' }).find((r: any) => r.id === 'temp-arrhenius');
    expect([M.shownForComparison(ref), M.fmt(ref)]).toEqual([null, '—']);
    expect(M.withheldText(ref)).toBe('Not shown: this start\'s resistance is not a measurement (no start).');
  });
});

describe('review round 1 (D9 class): the trip detail\'s alternator floor never uses a stuck temperature', () => {
  const T = () => require('../src/app/trip/[id]').default;
  const driveRows = (t0: number, temp: (s: number) => number): Row[] => {
    const rows: Row[] = [];
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 + s, volts: 13.22, amps: 0.1, tempC: temp(s), soc: null });
    for (let s = 60; s <= 2 * H; s += 60) rows.push({ epochS: t0 + 20 * 60 + s, volts: 12.6, amps: -0.04, tempC: temp(s), soc: null });
    return rows;
  };
  it('a stuck 39 °C: the 25 °C floor and no "(the floor for 39 °C)"', async () => {
    const dev = 'b54trpd00001';
    const { summary } = await addVehicle(dev);
    const t0 = NOW - 6 * H;
    await DB.insertSamples(dev, driveRows(t0, () => 39) as any);
    await DB.upsertAnnotation(owner(dev, 'TEMP_FROZEN', t0 - 4 * H, null));
    only(summary);
    setParams({ id: `${dev}:${t0}` });
    const Tr = T();
    const text = await render(<Tr />);
    expect(text).toContain('Alternator, average');
    expect(text).toMatch(/The alternator averaged below 13\.50 V/);
    expect(text).not.toContain('the floor for 39 °C');
  });
  it('control: a working sensor near 39 °C keeps its allowance and says so', async () => {
    const dev = 'b54trpd00002';
    const { summary } = await addVehicle(dev);
    const t0 = NOW - 6 * H;
    await DB.insertSamples(dev, driveRows(t0, (s) => working(39, s)) as any);
    only(summary);
    setParams({ id: `${dev}:${t0}` });
    const Tr = T();
    const text = await render(<Tr />);
    expect(text).toMatch(/The alternator averaged below 13\.2\d V \(the floor for 39 °C\)/);
  });
});

/*
 * A vehicle whose board has gone on to another one (OPEN_WORK E14; ship-gate review 2026-11-05). The real screen over the
 * real database: nothing the board recorded after its last start here may read as this vehicle's, and nothing on this
 * screen may act on that board.
 */
describe('History only: a vehicle whose board has moved on', () => {
  const NOW_S = NOW;
  /** A drive, then parked for `hours`: after long enough, a plainly chargeable resting reading. */
  const driveThenRest = (stopS: number, hours: number): Row[] => {
    const rows: Row[] = [];
    for (let s = -1800; s <= 0; s += 30) rows.push({ epochS: stopS + s, volts: 14.1, amps: 20, tempC: working(25, s + 1800), soc: null });
    for (let s = 60; s <= hours * H; s += 60) rows.push({ epochS: stopS + s, volts: 12.55, amps: -0.03, tempC: working(25, s), soc: null });
    return rows;
  };
  async function movedVehicle(dev: string) {
    const { vid, summary } = await addVehicle(dev);
    const lastCrankS = NOW_S - 20 * 24 * H;
    await DB.insertCranks(dev, `bat-${dev}`, [crankAt(1, lastCrankS - 2 * 24 * H), crankAt(2, lastCrankS - 24 * H), crankAt(3, lastCrankS)] as any);
    const other = `veh-other-${dev}`;
    await DB.createVehicle({ id: other, name: 'The New Car' });
    await DB.upsertDevice({ device_id: dev, vehicle_id: other, transport: 'ble', peripheral_id: `p-${dev}` });
    // A rest from long after the board left, on the new car's battery: a settled, plainly chargeable reading.
    await DB.insertSamples(dev, driveThenRest(NOW_S - 18 * H, 17) as any);
    // A start after the board left, on the new car's battery.
    await DB.createBattery({ id: `bat-other-${dev}`, vehicle_id: other, device_id: dev, chemistry: Chemistry.Flooded, rated_cca: 640, rated_ah: 50, installed_at: NOW_S - 19 * 24 * H } as any);
    await DB.insertCranks(dev, `bat-other-${dev}`, [crankAt(4, NOW_S - 5 * H)] as any);
    const movedBoard = { deviceId: dev, movedToName: 'The New Car', lastCrankS, zeroed: null };
    return { vid, lastCrankS, moved: { ...summary, device: null, movedBoard, socState: null, lastSample: null, lastRest: null, chargeInputs: null } };
  }

  it('shows it as history, with no charge figure and nothing from after the board left', async () => {
    const { vid, moved } = await movedVehicle('b54moved0001');
    only(moved);
    setParams({ id: vid });
    const Vs = require('../src/app/vehicle/[id]').default;
    const text = await render(<Vs />);
    expect(text).toContain('History only');
    expect(text).toContain('This monitor is on The New Car now');
    expect(text).toMatch(/State of charge\s+—/);
    expect(text).toContain('monitor moved');
    expect(text).not.toMatch(/State of charge\s+\d/);
    expect(text).not.toMatch(/Implies\s+\d/);
    expect(text).not.toContain('Live');
    expect(text).not.toContain('last rest,');
    expect(text).not.toContain('nothing measured yet');
  });

  it('hands the board on the other car to nothing that acts on one: Replaced the monitor carries no board', async () => {
    const { vid, moved } = await movedVehicle('b54moved0002');
    only(moved);
    setParams({ id: vid });
    const { Alert } = require('react-native');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined as any);
    const Vs = require('../src/app/vehicle/[id]').default;
    let tree: any = null;
    await act(async () => { tree = TestRenderer.create(<Vs />); });
    mounted.add(tree);
    await settle();
    await openVehicleDisclosures(tree);
    await settle();
    const btn = tree.root.findAll((n: any) => n.props?.label === 'Replaced the monitor' && typeof n.props?.onPress === 'function')[0];
    expect(btn).toBeDefined();
    await act(async () => { btn.props.onPress(); });
    const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    const push = require('expo-router').__router.push as jest.Mock;
    push.mockClear();
    await act(async () => { buttons.find((b) => b.text === 'Find a monitor')!.onPress!(); });
    expect(push.mock.calls[push.mock.calls.length - 1][0]).toMatchObject({ pathname: '/connect', params: { replacing: '' } });
    alert.mockRestore();
  });

  it('the Trips tab counts this vehicle\'s starts only: the new car\'s start is not listed here', async () => {
    const { moved } = await movedVehicle('b54moved0004');
    only(moved);
    const T = require('../src/app/(tabs)/trips').default;
    const text = await render(<T />);
    expect(text).toMatch(/3 starts with no drive/);
    expect(text).not.toMatch(/4 starts with no drive/);
  });

  it('the charge chart plots no resting reading from after the board left', async () => {
    const { vid, lastCrankS, moved } = await movedVehicle('b54moved0005');
    const dev = 'b54moved0005';
    for (const [k, at] of [lastCrankS - 3 * 24 * H, lastCrankS - 2 * 24 * H, NOW_S - 6 * H].entries()) {
      await DB.recordOcv(dev, { epochS: at, volts: 12.05 + k * 0.01, tempC: 25, restedS: 12 * H, source: 'device' } as any);
    }
    only(moved);
    setParams({ id: vid });
    const Vs = require('../src/app/vehicle/[id]').default;
    let tree: any = null;
    await act(async () => { tree = TestRenderer.create(<Vs />); });
    mounted.add(tree);
    await settle();
    await openVehicleDisclosures(tree);
    await settle();
    const charts = tree.root.findAll((n: any) => Array.isArray(n.props?.marks) && n.props.marks.length > 0);
    expect(charts.length).toBeGreaterThan(0);
    for (const c of charts) for (const m of c.props.marks) expect(m.t).toBeLessThanOrEqual(lastCrankS);
  });

  it('the rests list stops at the last start too, and has no "now"', async () => {
    const { vid, moved } = await movedVehicle('b54moved0003');
    only(moved);
    setParams({ id: vid });
    const L = require('../src/app/rests/[id]').default;
    const text = await render(<L />);
    expect(text).not.toContain('The reading that counts now');
    expect(text).not.toMatch(/Parked \d+ h now/);
    expect(text).not.toMatch(/\b1[67] h\b/);
  });
});
