/**
 * OPEN_WORK E16: what a vehicle shows once another is merged into it. The screens read every board's records, each
 * graded by that board's own anchors, and nothing is pooled into the health figure. Rendered on the real screens over
 * the real database layer; the production-row check was done by hand and is recorded in the PR.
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
import { earlierBoardsText } from '../src/domain/vehicleView';
import { vehicleHealth } from '../src/state/fleetHealth';
import { FIX, FIXTURE_CRANKS, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };
const NOW = Math.floor(Date.now() / 1000);
const H = 3600;
type Row = { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null };

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function settle() {
  for (let i = 0; i < 30; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise<void>((r) => setImmediate(r)); });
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
  mounted.add(tree as unknown as ReactTestRenderer);
  await settle();
  return tree as unknown as ReactTestRenderer;
}
const flat = (tree: ReactTestRenderer) => textOf(tree.toJSON()).replace(/\s+/g, ' ');
async function render(el: React.ReactElement): Promise<string> {
  const tree = await mount(el);
  await openVehicleDisclosures(tree);
  await settle();
  return flat(tree);
}
function textOfInstance(n: ReactTestInstance | string): string {
  return typeof n === 'string' ? n : n.children.map(textOfInstance).join(' ');
}

const crankAt = (seq: number, epochS: number, over: Record<string, unknown> = {}) => ({
  ...FIXTURE_CRANKS[1], seq, epochS, vRest: 12.6, vMin: 8.4, iPeak: -820, iAtVmin: -800, rInt: 0.00525, tempC: 39,
  flags: CFlag.TEMP_VALID, ...over,
});

/** A car on its new board, with an older vehicle merged into it on its old board. */
async function mergedCar(tag: string, opts: { merged?: boolean } = {}) {
  const dev = `mrgnew${tag}`;
  const oldDev = `mrgold${tag}`;
  const vid = `veh-${dev}`;
  const bid = `bat-${dev}`;
  const oldVid = `veh-${oldDev}`;
  const oldBid = `bat-${oldDev}`;
  const base = fixtureStore.getState().fleet[0];
  await DB.createVehicle({ id: vid, name: `Car ${tag}` });
  await DB.createBattery({ id: bid, vehicle_id: vid, device_id: dev, chemistry: Chemistry.Flooded, rated_cca: 640, rated_ah: 50, installed_at: NOW - 200 * 86400 });
  await DB.upsertDevice({ device_id: dev, vehicle_id: vid, firmware: '0.39.0', hardware: 'V2', transport: 'ble', peripheral_id: `p-${dev}`, last_seen_at: NOW, zeroed: 0 });
  await DB.createVehicle({ id: oldVid, name: `Old ${tag}` });
  await DB.createBattery({ id: oldBid, vehicle_id: oldVid, device_id: oldDev, chemistry: Chemistry.Flooded, rated_cca: 640, rated_ah: 50, installed_at: NOW - 300 * 86400 });
  await DB.upsertDevice({ device_id: oldDev, vehicle_id: oldVid, firmware: '0.39.0', hardware: 'V1', transport: 'ble', last_seen_at: NOW - 30 * 86400, zeroed: 0 });
  if (opts.merged !== false) await DB.setVehicleMergedInto(oldVid, vid);
  const summary = async () => {
    const earlierBoards = await DB.earlierBoardsForVehicle(vid);
    return {
      ...base,
      vehicle: { ...base.vehicle, id: vid, name: `Car ${tag}` },
      battery: { ...base.battery, id: bid, vehicle_id: vid, device_id: dev, rated_cca: 640, rated_ah: 50 },
      device: { ...base.device, device_id: dev, vehicle_id: vid, firmware: '0.39.0', peripheral_id: `p-${dev}` },
      soh: null, socState: null, lastSample: null, crankAnchors: [],
      earlierBoards: earlierBoards.length ? earlierBoards : undefined,
    };
  };
  const show = async () => {
    fixtureStore.setState({ fleet: [await summary()] as any, activeDeviceId: FIX.deviceId, transport: null } as any);
    setParams({ id: vid });
  };
  return { dev, oldDev, vid, bid, oldVid, oldBid, show };
}
const ownStarts = async (dev: string, bid: string) => DB.insertCranks(dev, { id: bid, startEpoch: null },
  [1, 2, 3, 4].map((seq) => crankAt(seq, NOW - (20 - seq) * H, { tempC: 30 + seq, vMin: 8.4 })) as any);

const R = (m: string) => require(m).default;
const ROUTES = ['../src/app/vehicle/[id]', '../src/app/history/[id]', '../src/app/crank/[id]', '../src/app/rests/[id]', '../src/app/rest/[id]', '../src/app/(tabs)/trips', '../src/app/trip/[id]'];

beforeAll(async () => {
  for (const m of ROUTES) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);
beforeEach(() => { resetFixture(); setParams({}); });
afterEach(async () => { await unmountAll(); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

describe('the start history', () => {
  it('lists both boards newest first, even where seq repeats, and each row opens its own board\'s start', async () => {
    const c = await mergedCar('hist0001');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { vMin: 8.1, tempC: 33 })] as any);
    await c.show();
    const tree = await mount(React.createElement(R('../src/app/history/[id]')));
    const text = flat(tree);
    expect(text).toContain('5 recorded starts');
    expect(text).toContain('dipped to 8.10 V');
    expect(text.indexOf('dipped to 8.40 V')).toBeLessThan(text.indexOf('dipped to 8.10 V'));
    const row = tree.root.findAll((n) => typeof n.props?.onPress === 'function' && textOfInstance(n).includes('dipped to 8.10 V'))[0];
    const push = require('expo-router').__router.push as jest.Mock;
    push.mockClear();
    await act(async () => { row.props.onPress(); });
    expect(push).toHaveBeenCalledWith(`/crank/${c.oldDev}:1?vehicle=${c.vid}`);
  });

  it('breaks the chart line between boards and says so; one board alone says nothing about it', async () => {
    const c = await mergedCar('hist0002');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [1, 2].map((seq) => crankAt(seq, NOW - (200 - seq) * H, { tempC: 33 + seq })) as any);
    await c.show();
    const text = await render(React.createElement(R('../src/app/history/[id]')));
    expect(text).toContain('The line also breaks where the monitor itself changed');
    expect(text).toContain('These 6 starts');
    const alone = await mergedCar('hist0003', { merged: false });
    await ownStarts(alone.dev, alone.bid);
    await alone.show();
    expect(await render(React.createElement(R('../src/app/history/[id]')))).not.toContain('monitor itself changed');
  });

  it('grades an earlier board\'s start by that board\'s rested reading, not the live board\'s', async () => {
    const c = await mergedCar('hist0004');
    await ownStarts(c.dev, c.bid);
    // On its key-on voltage alone this start is under the charge gate. A long rest on ITS board lifts it.
    const at = NOW - 200 * H;
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, at, { vRest: 12.1, vMin: 8.0, tempC: 30 })] as any);
    const d = await DB.db();
    await d.runAsync('INSERT INTO ocv_readings (device_id, epoch_s, volts, temp_c, soc, rested_s) VALUES (?,?,?,?,?,?)',
      [c.oldDev, at - 3600, 12.65, 30, 0.9, 12 * H]);
    await c.show();
    const text = await render(React.createElement(R('../src/app/history/[id]')));
    expect(text).toContain('These 5 starts');
    expect(text).not.toContain('not plotted');
  });

  it('a start refused on the earlier board is counted as refused, not lost', async () => {
    const c = await mergedCar('hist0005');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { flags: CFlag.TEMP_VALID | CFlag.REST_UNCERTAIN, tempC: 33 })] as any);
    await c.show();
    const text = await render(React.createElement(R('../src/app/history/[id]')));
    expect(text).toContain('1 start is not plotted');
    expect(text).toContain('5 recorded starts');
  });
});

describe('the crank screen', () => {
  it('judges an earlier board\'s start by that board\'s anchors, as the list does', async () => {
    const c = await mergedCar('crnk0001');
    const at = NOW - 200 * H;
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, at, { vRest: 12.1, vMin: 8.0, tempC: 30 })] as any);
    const d = await DB.db();
    await d.runAsync('INSERT INTO ocv_readings (device_id, epoch_s, volts, temp_c, soc, rested_s) VALUES (?,?,?,?,?,?)',
      [c.oldDev, at - 3600, 12.65, 30, 0.9, 12 * H]);
    await c.show();
    setParams({ id: `${c.oldDev}:1`, vehicle: c.vid });
    const text = await render(React.createElement(R('../src/app/crank/[id]')));
    expect(text).toContain('Lowest 8.000 V');
    expect(text).not.toContain('Not a health measurement');
  });
  it('and with no rested reading on that board it is refused, whatever the live board holds', async () => {
    const c = await mergedCar('crnk0002');
    const at = NOW - 200 * H;
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, at, { vRest: 12.1, vMin: 8.0, tempC: 30 })] as any);
    const d = await DB.db();
    await d.runAsync('INSERT INTO ocv_readings (device_id, epoch_s, volts, temp_c, soc, rested_s) VALUES (?,?,?,?,?,?)',
      [c.dev, at - 3600, 12.65, 30, 0.9, 12 * H]);
    await c.show();
    setParams({ id: `${c.oldDev}:1`, vehicle: c.vid });
    const text = await render(React.createElement(R('../src/app/crank/[id]')));
    expect(text).toContain('Not a health measurement');
  });
});

describe('the vehicle screen and its health figure', () => {
  it('says the history includes an earlier monitor and health does not', async () => {
    const c = await mergedCar('vehc0001');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await c.show();
    const text = await render(React.createElement(R('../src/app/vehicle/[id]')));
    expect(text).toContain('History includes an earlier monitor');
    expect(text).toContain('Health uses this monitor only');
    expect(text).not.toMatch(/See all \d/);
  });

  it('the health figure is the same with and without the merge: nothing is pooled', async () => {
    const c = await mergedCar('vehc0002', { merged: false });
    await ownStarts(c.dev, c.bid);
    // Far worse than the live board's starts, so any pooling would move the median.
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null },
      [1, 2, 3, 4, 5, 6].map((seq) => crankAt(seq, NOW - (seq + 30) * H, { vMin: 6.5, rInt: 0.0075, tempC: 33 })) as any);
    const vehicle = (await DB.getVehicle(c.vid))!;
    const battery = await DB.currentBattery(c.vid);
    const device = (await DB.getDeviceForVehicle(c.vid))!;
    const before = await vehicleHealth({ vehicle, battery, device });
    await DB.setVehicleMergedInto(c.oldVid, c.vid);
    const after = await vehicleHealth({ vehicle, battery, device });
    expect(before.soh?.subsets?.all.seqs).toEqual([4, 3, 2, 1]);
    expect(before.soh?.subsets?.all.r25).toBeGreaterThan(0);
    expect(after.soh?.subsets?.all.seqs).toEqual([4, 3, 2, 1]);
    expect(after.soh?.subsets?.all.r25).toBe(before.soh?.subsets?.all.r25);
    expect(after.soh?.soh).toBe(before.soh?.soh);
  });

  it('the line spans every earlier board, and names one or several', () => {
    const a = { firstCrankS: Date.UTC(2026, 8, 15, 12) / 1000, lastCrankS: Date.UTC(2026, 9, 20, 12) / 1000 };
    const b = { firstCrankS: Date.UTC(2026, 9, 21, 12) / 1000, lastCrankS: Date.UTC(2026, 9, 28, 12) / 1000 };
    expect(earlierBoardsText([a])).toMatch(/^History includes an earlier monitor, Sep 15 to Oct 20\./);
    expect(earlierBoardsText([a, b])).toMatch(/^History includes earlier monitors, Sep 15 to Oct 28\./);
  });
});

describe('rests', () => {
  const rest = (stopS: number, hours: number): Row[] => {
    const rows: Row[] = [];
    for (let s = 0; s <= 30 * 60; s += 30) rows.push({ epochS: stopS - 30 * 60 + s, volts: 14.1, amps: 20, tempC: 22 + (s % 60) / 60, soc: null });
    for (let s = 60; s <= hours * H; s += 60) rows.push({ epochS: stopS + s, volts: 12.58 + 0.15 * Math.exp(-s / (3 * H)), amps: -0.03, tempC: 22 + (s % 120) / 120, soc: null });
    return rows;
  };
  it('lists an earlier board\'s rests and opens them on that board, but none is "the reading that counts now"', async () => {
    const c = await mergedCar('rest0001');
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, rest(NOW - 100 * H, 17) as any);
    await c.show();
    const tree = await mount(React.createElement(R('../src/app/rests/[id]')));
    const text = flat(tree);
    expect(text).toMatch(/\b1 rest\b/);
    expect(text).not.toContain('The reading that counts now');
    const row = tree.root.findAll((n) => typeof n.props?.onPress === 'function' && /\d\.\d{3} V/.test(textOfInstance(n)))[0];
    const push = require('expo-router').__router.push as jest.Mock;
    push.mockClear();
    await act(async () => { row.props.onPress(); });
    expect(push.mock.calls[0][0]).toMatch(new RegExp(`^/rest/${c.oldDev}:.*\\?vehicle=${c.vid}$`));
  });
  it('the live board\'s rest is still the one that counts now, with both listed', async () => {
    const c = await mergedCar('rest0002');
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, rest(NOW - 100 * H, 17) as any);
    await DB.insertSamples(c.dev, rest(NOW - 30 * H, 17) as any);
    await c.show();
    const text = flat(await mount(React.createElement(R('../src/app/rests/[id]'))));
    expect(text).toMatch(/\b2 rests\b/);
    expect(text).toContain('The reading that counts now');
  });
});

describe('drives', () => {
  const drive = (t0: number): Row[] => {
    const rows: Row[] = [];
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.0, amps: 5, tempC: 30 + (s % 60) / 60, soc: null });
    return rows;
  };
  const list = async () => flat(await mount(React.createElement(R('../src/app/(tabs)/trips'))));
  it('an earlier board\'s drives show under the vehicle, and one inside a bench session does not', async () => {
    const c = await mergedCar('trip0001');
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 100 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, [...drive(NOW - 100 * H), ...drive(NOW - 90 * H)] as any);
    await c.show();
    expect(await list()).toContain('2 drives');
    await DB.upsertAnnotation({
      id: `${c.oldDev}:BENCH:${NOW - 91 * H}`, device_id: c.oldDev, kind: 'BENCH', from_s: NOW - 91 * H, to_s: NOW - 89 * H, source: 'owner',
      detector: null, detector_version: null, params: null, note: 'test', retracted_at: null, created_at: NOW, updated_at: NOW,
    } as any);
    await c.show();
    fixtureStore.setState({ fleet: [...fixtureStore.getState().fleet] } as any);
    const text = await list();
    expect(text).toContain('1 drive');
    expect(text).toContain('Car trip0001');
    expect(text).not.toContain('Old trip0001');
  });
  it('a board now on another car stops at its last start here', async () => {
    const c = await mergedCar('trip0002');
    await DB.createVehicle({ id: 'veh-elsewhere', name: 'Elsewhere' });
    await DB.upsertDevice({ device_id: c.oldDev, vehicle_id: 'veh-elsewhere', transport: 'ble', last_seen_at: NOW });
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 100 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, [...drive(NOW - 100 * H), ...drive(NOW - 90 * H)] as any);
    await c.show();
    expect(await list()).toContain('1 drive');
  });
});

describe('the export', () => {
  it('choosing the vehicle brings what was merged into it, under its own name and battery', async () => {
    const c = await mergedCar('expt0001');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    const { gatherExportInput } = require('../src/lib/export') as typeof import('../src/lib/export');
    const { buildExport } = require('../src/domain/exportBuilder') as typeof import('../src/domain/exportBuilder');
    const sel = { vehicleIds: [c.vid], kinds: ['vehicles', 'batteries', 'cranks'] } as any;
    const entries = buildExport(sel, await gatherExportInput(sel, 'test'));
    const body = (re: RegExp) => Buffer.from(entries.find((e) => re.test(e.name))!.data).toString('utf8');
    expect(body(/vehicles\.csv$/)).toContain('Old expt0001');
    expect(body(/vehicles\.csv$/)).toContain('Car expt0001');
    expect(entries.some((e) => e.name.startsWith('cranks/') && Buffer.from(e.data).toString('utf8').split('\n').length > 1 && e.name.includes('old'))).toBe(true);
  });
});
