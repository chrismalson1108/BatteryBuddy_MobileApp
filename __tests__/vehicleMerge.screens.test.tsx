/**
 * OPEN_WORK E16, E20: what a vehicle shows once another is merged into it. It reads as one car: one start list and
 * chart, one health figure, one rest list. Rendered on the real screens over the real database layer.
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
import { measurementRefusal } from '../src/domain/sohEstimation';
import { chargeCalFromSnapshots } from '../src/domain/socCharge';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';
import { restChargeText } from '../src/ui/restTier';
import { loadRestsQualified } from '../src/lib/restsData';
import { ResistanceChart } from '../src/ui/ResistanceChart';
import { TrendChart } from '../src/ui/charts';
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
async function mergedCar(tag: string, opts: { merged?: boolean; oldChem?: Chemistry; oldZeroed?: number; oldAh?: number } = {}) {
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
  await DB.createBattery({ id: oldBid, vehicle_id: oldVid, device_id: oldDev, chemistry: opts.oldChem ?? Chemistry.Flooded, rated_cca: 640, rated_ah: opts.oldAh ?? 50, installed_at: NOW - 300 * 86400 });
  await DB.upsertDevice({ device_id: oldDev, vehicle_id: oldVid, firmware: '0.39.0', hardware: 'V1', transport: 'ble', last_seen_at: NOW - 30 * 86400, zeroed: opts.oldZeroed ?? 0 });
  if (opts.merged !== false) await DB.setVehicleMergedInto(oldVid, vid);
  const summary = async () => {
    const earlierBoards = await DB.earlierBoardsForVehicle(vid);
    const health = await vehicleHealth({
      vehicle: (await DB.getVehicle(vid))!, battery: await DB.currentBattery(vid), device: (await DB.getDeviceForVehicle(vid))!,
    });
    return {
      ...base,
      vehicle: { ...base.vehicle, id: vid, name: `Car ${tag}` },
      battery: { ...base.battery, id: bid, vehicle_id: vid, device_id: dev, rated_cca: 640, rated_ah: 50 },
      device: { ...base.device, device_id: dev, vehicle_id: vid, firmware: '0.39.0', peripheral_id: `p-${dev}` },
      soh: null, socState: null, lastSample: null, crankAnchors: health.crankAnchors,
      earlierBoards: earlierBoards.length ? earlierBoards : undefined,
    };
  };
  const show = async (over: Record<string, unknown> = {}) => {
    fixtureStore.setState({ fleet: [{ ...await summary(), ...over }] as any, activeDeviceId: FIX.deviceId, transport: null } as any);
    setParams({ id: vid });
  };
  return { dev, oldDev, vid, bid, oldVid, oldBid, show };
}
const ownStarts = async (dev: string, bid: string) => DB.insertCranks(dev, { id: bid, startEpoch: null },
  [1, 2, 3, 4].map((seq) => crankAt(seq, NOW - (20 - seq) * H, { tempC: 30 + seq, vMin: 8.4 })) as any);

const R = (m: string) => require(m).default;
const ROUTES = ['../src/app/(tabs)/index', '../src/app/vehicle/[id]', '../src/app/history/[id]', '../src/app/crank/[id]', '../src/app/rests/[id]', '../src/app/rest/[id]', '../src/app/(tabs)/trips', '../src/app/trip/[id]'];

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

  it('draws one line through both boards, and names the earlier monitor only in its small print', async () => {
    const c = await mergedCar('hist0002');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [1, 2].map((seq) => crankAt(seq, NOW - (200 - seq) * H, { tempC: 33 + seq })) as any);
    await c.show();
    const text = await render(React.createElement(R('../src/app/history/[id]')));
    expect(text).toContain('These 6 starts');
    expect(text).toContain('Each point is one start the health figure uses');
    expect(text).toContain("came from this car's earlier monitor");
    const chart = (await mount(React.createElement(R('../src/app/history/[id]')))).root.findByType(ResistanceChart);
    expect(chart.props.points).toHaveLength(6);
    expect(chart.props.points.filter((p: any) => p.breakBefore)).toHaveLength(0);
    const alone = await mergedCar('hist0003', { merged: false });
    await ownStarts(alone.dev, alone.bid);
    await alone.show();
    expect(await render(React.createElement(R('../src/app/history/[id]')))).not.toContain('earlier monitor');
  });

  it('a rested reading on either board lifts a start: the car has one battery', async () => {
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
    expect(text).not.toMatch(/(isn't|aren't) on the chart because/);   // E46 row 38b: the Glance wording, duplicated (C.0)
  });

  it('a start refused on the earlier board is counted as refused, not lost', async () => {
    const c = await mergedCar('hist0005');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { flags: CFlag.TEMP_VALID | CFlag.REST_UNCERTAIN, tempC: 33 })] as any);
    await c.show();
    const text = await render(React.createElement(R('../src/app/history/[id]')));
    expect(text).toContain('1 start is not plotted');
    // The positive control for the absence pins above: the Glance line is there when a start is left off.
    expect(text).toMatch(/1 start isn't on the chart because it couldn't be measured cleanly/);
    expect(text).toContain('the health figure refuses it');
    expect(text).toContain('5 recorded starts');
  });

  it('orders by time across boards, so an earlier board\'s newer start comes first, and caps the whole list', async () => {
    const c = await mergedCar('hist0006');
    await DB.insertCranks(c.dev, { id: c.bid, startEpoch: null }, [crankAt(1, NOW - 50 * H, { vMin: 8.4 })] as any);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 10 * H, { vMin: 8.1 })] as any);
    await c.show();
    const text = flat(await mount(React.createElement(R('../src/app/history/[id]'))));
    expect(text.indexOf('dipped to 8.10 V')).toBeLessThan(text.indexOf('dipped to 8.40 V'));
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null },
      Array.from({ length: 300 }, (_, i) => crankAt(i + 2, NOW - (60 + i) * H)) as any);
    await c.show();
    expect(flat(await mount(React.createElement(R('../src/app/history/[id]'))))).toContain('Latest 300 starts');
  });

  it('a merged vehicle\'s start on the live board itself is listed in order, once', async () => {
    const c = await mergedCar('hist0007');
    await DB.insertCranks(c.dev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 10 * H, { vMin: 8.1 })] as any);
    await DB.insertCranks(c.dev, { id: c.bid, startEpoch: null }, [crankAt(2, NOW - 50 * H, { vMin: 8.4 })] as any);
    await c.show();
    const text = flat(await mount(React.createElement(R('../src/app/history/[id]'))));
    expect(text).toContain('2 recorded starts');
    expect(text.indexOf('dipped to 8.10 V')).toBeLessThan(text.indexOf('dipped to 8.40 V'));
  });

  it('offers "Download graph" only on the live board, and a trace on one board does not mark the same seq on another', async () => {
    const c = await mergedCar('hist0008');
    await DB.insertCranks(c.dev, { id: c.bid, startEpoch: null }, [crankAt(1, NOW - 20 * H, { vMin: 8.4 })] as any);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { vMin: 8.1 }), crankAt(2, NOW - 201 * H, { vMin: 8.2 })] as any);
    await DB.saveWaveform(c.oldDev, 1, [{ tMs: 0, volts: 12, amps: 0 }, { tMs: 1, volts: 8, amps: -800 }] as any);
    await c.show();
    const count = (t: string, w: string) => t.split(w).length - 1;
    const idle = flat(await mount(React.createElement(R('../src/app/history/[id]'))));
    // E46 A.9 row 39: "Graph" -> "Start graph saved", "Get graph" -> "Download graph"; the old words are gone too.
    expect(count(idle, 'Start graph saved')).toBe(1);
    expect(count(idle, 'Download graph')).toBe(0);
    expect(count(idle, 'Get graph')).toBe(0);
    await c.show();
    fixtureStore.setState({ activeDeviceId: c.dev, connection: { ...fixtureStore.getState().connection, phase: 'ready' }, transport: {} } as any);
    const live = flat(await mount(React.createElement(R('../src/app/history/[id]'))));
    expect(count(live, 'Download graph')).toBe(1);
  });

  it('fails closed when an earlier board\'s marks cannot be read: no chart, no R, as with the live board\'s', async () => {
    const c = await mergedCar('hist0009');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await c.show();
    const th = require('../src/lib/tempHealth');
    const realMark = th.markCrankContext;
    const spy = jest.spyOn(th, 'markCrankContext').mockImplementation(async (...a: any[]) => {
      if (a[0] === c.oldDev) throw new Error('test: no marks');
      return realMark(...a);
    });
    try {
      const { HISTORY_MARKS_FAILED_TEXT } = require('../src/app/history/[id]');
      const text = await render(React.createElement(R('../src/app/history/[id]')));
      expect(text).toContain(HISTORY_MARKS_FAILED_TEXT);
      expect(text).not.toMatch(/\d+\.\d mΩ/);
    } finally { spy.mockRestore(); }
  });

  describe('the earlier board\'s own chemistry and readings', () => {
    /** A key-on voltage flooded admits and AGM refuses, read from the gate itself so this cannot drift from the curves. */
    const splitVolts = (() => {
      const probe = (v: number) => crankAt(1, NOW - 200 * H, { vRest: v, vMin: 8.0, tempC: 30 }) as any;
      for (let v = 12.0; v < 13.0; v += 0.01) {
        if (measurementRefusal(probe(v), Chemistry.Flooded, null) == null && measurementRefusal(probe(v), Chemistry.AGM, null)?.reason === 'below-soc-gate') return v;
      }
      throw new Error('no voltage separates the two curves');
    })();
    const at = NOW - 200 * H;
    const start = () => [crankAt(1, at, { vRest: splitVolts, vMin: 8.0, tempC: 30 })] as any;

    it('history grades by the earlier battery\'s chemistry, not the live one\'s', async () => {
      const c = await mergedCar('chem0001', { oldChem: Chemistry.AGM });
      await ownStarts(c.dev, c.bid);
      await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, start());
      await c.show();
      expect(await render(React.createElement(R('../src/app/history/[id]')))).toContain('1 start is not plotted');
    });
    it('the crank screen does too', async () => {
      const c = await mergedCar('chem0002', { oldChem: Chemistry.AGM });
      await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, start());
      await c.show();
      setParams({ id: `${c.oldDev}:1`, vehicle: c.vid });
      expect(await render(React.createElement(R('../src/app/crank/[id]')))).toContain('Not a health measurement');
    });
    it('a frozen rested reading on that board lifts nothing', async () => {
      const c = await mergedCar('anch0001');
      await ownStarts(c.dev, c.bid);
      await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, at, { vRest: 12.1, vMin: 8.0, tempC: 30 })] as any);
      const d = await DB.db();
      await d.runAsync('INSERT INTO ocv_readings (device_id, epoch_s, volts, temp_c, soc, rested_s) VALUES (?,?,?,?,?,?)',
        [c.oldDev, at - 3600, 12.65, 30, 0.9, 12 * H]);
      await DB.upsertAnnotation({
        id: `${c.oldDev}:TEMP_FROZEN:${at - 7200}`, device_id: c.oldDev, kind: 'TEMP_FROZEN', from_s: at - 7200, to_s: at - 1800, source: 'owner',
        detector: null, detector_version: null, params: null, note: 'test', retracted_at: null, created_at: NOW, updated_at: NOW,
      } as any);
      await c.show();
      expect(await render(React.createElement(R('../src/app/history/[id]')))).toContain('1 start is not plotted');
    });
    it('a rest in that board\'s log lifts its start, with no stored reading at all', async () => {
      const c = await mergedCar('anch0002');
      await ownStarts(c.dev, c.bid);
      const rows: Row[] = [];
      for (let s = 12 * H; s > 0; s -= 60) rows.push({ epochS: at - s, volts: 12.62, amps: -0.03, tempC: 30 + (s % 180) / 180, soc: null });
      await DB.insertSamples(c.oldDev, rows as any);
      await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, at, { vRest: 12.1, vMin: 8.0, tempC: 30 })] as any);
      await c.show();
      const text = await render(React.createElement(R('../src/app/history/[id]')));
      expect(text).toContain('These 5 starts');
      expect(text).not.toContain('not plotted');
      expect(text).not.toMatch(/(isn't|aren't) on the chart because/);   // E46 row 38b: the Glance wording, duplicated (C.0)
    });
  });
});

describe('the crank screen', () => {
  it('judges an earlier board\'s start with every board\'s anchors, as the list does', async () => {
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
  it('and a rested reading from the live board counts for it too', async () => {
    const c = await mergedCar('crnk0002');
    const at = NOW - 200 * H;
    await DB.insertCranks(c.dev, { id: c.bid, startEpoch: null }, [crankAt(1, NOW - 20 * H, { tempC: 33 })] as any);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, at, { vRest: 12.1, vMin: 8.0, tempC: 30 })] as any);
    const d = await DB.db();
    await d.runAsync('INSERT INTO ocv_readings (device_id, epoch_s, volts, temp_c, soc, rested_s) VALUES (?,?,?,?,?,?)',
      [c.dev, at - 3600, 12.65, 30, 0.9, 12 * H]);
    await c.show();
    setParams({ id: `${c.oldDev}:1`, vehicle: c.vid });
    expect(await render(React.createElement(R('../src/app/crank/[id]')))).not.toContain('Not a health measurement');
  });
  it('and with no rested reading on either board it is refused', async () => {
    const c = await mergedCar('crnk0003');
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { vRest: 12.1, vMin: 8.0, tempC: 30 })] as any);
    await c.show();
    setParams({ id: `${c.oldDev}:1`, vehicle: c.vid });
    expect(await render(React.createElement(R('../src/app/crank/[id]')))).toContain('Not a health measurement');
  });
});

describe('the vehicle screen and its health figure', () => {
  it('shows the whole list behind one "See all", with no count of one board\'s starts', async () => {
    const c = await mergedCar('vehc0001');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await c.show();
    const text = await render(React.createElement(R('../src/app/vehicle/[id]')));
    expect(text).toContain('See all');
    expect(text).not.toMatch(/See all \d/);
    expect(text).not.toContain('Health uses this monitor only');
  });

  it('the health figure takes every board\'s starts, each kept distinct though seq repeats', async () => {
    const c = await mergedCar('vehc0002', { merged: false });
    await ownStarts(c.dev, c.bid);
    // Higher resistance than the live board's, so pooling must move the median.
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null },
      [1, 2, 3, 4, 5, 6].map((seq) => crankAt(seq, NOW - (seq + 30) * H, { vMin: 6.5, rInt: 0.0075, tempC: 33 })) as any);
    const vehicle = (await DB.getVehicle(c.vid))!;
    const battery = await DB.currentBattery(c.vid);
    const device = (await DB.getDeviceForVehicle(c.vid))!;
    const before = await vehicleHealth({ vehicle, battery, device });
    await DB.setVehicleMergedInto(c.oldVid, c.vid);
    const after = await vehicleHealth({ vehicle, battery, device });
    expect(before.soh?.subsets?.all.seqs).toEqual([4, 3, 2, 1]);
    const seqs = after.soh?.subsets?.all.seqs ?? [];
    expect(seqs).toHaveLength(10);
    expect(new Set(seqs).size).toBe(10);
    expect(seqs.slice(0, 4)).toEqual([4, 3, 2, 1]);
    expect(after.soh?.subsets?.all.r25).toBeGreaterThan(before.soh?.subsets?.all.r25 ?? Infinity);
  });

});

describe('the vehicle screen\'s charts', () => {
  const earlier = (deviceId: string, t0: number) => ({
    deviceId,
    soc: { counted: [{ t: t0, v: 80 }, { t: t0 + H, v: 81 }], rested: [{ t: t0 + 2 * H, v: 82, volts: 12.6, settled: true }], longestUnanchoredH: 30 },
    terminal: [{ t: t0, v: 12.6 }, { t: t0 + H, v: 12.7 }, { t: t0 + 2 * H, v: 12.8 }],
  });
  const charts = async (c: { vid: string }) => {
    setParams({ id: c.vid });
    const tree = await mount(React.createElement(R('../src/app/vehicle/[id]')));
    await openVehicleDisclosures(tree);
    await settle();
    return { tree, trend: tree.root.findAllByType(TrendChart), resistance: tree.root.findAllByType(ResistanceChart) };
  };
  const loaderModule = () => require('../src/lib/earlierBoardHistory') as typeof import('../src/lib/earlierBoardHistory');

  it('charge, voltage and resistance carry the earlier board\'s points as one line, with its small print', async () => {
    const c = await mergedCar('char0001');
    await ownStarts(c.dev, c.bid);
    const t0 = NOW - 400 * H;
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, t0, { tempC: 33 })] as any);
    const spy = jest.spyOn(loaderModule(), 'loadEarlierHistory').mockImplementation(async () => earlier(c.oldDev, t0) as any);
    try {
      await c.show();
      const { tree, trend, resistance } = await charts(c);
      const soc = trend.find((x) => x.props.unit === '%' && x.props.data.some((p: any) => p.v === 80));
      expect(soc?.props.data.map((p: any) => p.t).slice(0, 2)).toEqual([t0, t0 + H]);
      expect(soc?.props.marks.some((m: any) => m.t === t0 + 2 * H)).toBe(true);
      const volts = trend.find((x) => x.props.data.some((p: any) => p.v === 12.8 && p.t === t0 + 2 * H));
      expect(volts).toBeDefined();
      expect(volts?.props.gapS).toBe(3 * H);
      const pts = resistance[0].props.points;
      expect(pts[0].t).toBe(t0);
      expect(pts).toHaveLength(5);
      expect(pts.filter((p: any) => p.breakBefore)).toHaveLength(0);
      const text = flat(tree);
      expect(text).toContain('Internal resistance over time');
      expect(text).toContain("came from this car's earlier monitor");
      expect(text).not.toContain('two rulers');
      expect(spy.mock.calls[0][0].deviceId).toBe(c.oldDev);
    } finally { spy.mockRestore(); }
  });

  it('the End of life card shows where the battery stands and the trend, with no date', async () => {
    const c = await mergedCar('char0006');
    await c.show({
      eol: {
        rNowOhm: 0.00554, rNewOhm: 0.00354, rLineOhm: 0.00545, rLineLoOhm: 0.00454, rLineHiOhm: 0.00649, position: 'at', pctOfLine: 101.6,
        ratedCca: 640, impliedCca: 409, lineCca: 416, trend: { slopePctPerYr: 32, lo: -5, hi: 69, nStarts: 78, spanDays: 37 },
      },
    });
    const { tree } = await charts(c);
    expect(tree.root.findAllByProps({ testID: 'eol-replace-line-bar' }).length).toBeGreaterThan(0);
    const text = flat(tree);
    expect(text).toContain('At the replace line · Preliminary');
    expect(text).toContain('Now 5.54 mΩ. Replace at 5.45 mΩ.');
    expect(text).toContain('It cranks like about 409 CCA. The line is 416 CCA, 65 % of its 640 rating.');
    expect(text).toContain('No clear change in resistance yet: somewhere between -5 and +69 % a year, from 78 starts over 37 days.');
    expect(text).toContain('A replacement date takes 20 days of overnight starts over 90 days.');
    expect(text).toContain('anywhere from 4.54 to 6.49 mΩ');
  });

  it('with no card to show, there is no End of life row for it', async () => {
    const c = await mergedCar('char0007', { merged: false });
    await c.show({ eol: undefined });
    const { tree } = await charts(c);
    expect(tree.root.findAllByProps({ testID: 'vehicle-eol-toggle' })).toHaveLength(0);
  });

  it('a board with nothing merged asks for nothing and says nothing about monitors', async () => {
    const c = await mergedCar('char0002', { merged: false });
    await ownStarts(c.dev, c.bid);
    const spy = jest.spyOn(loaderModule(), 'loadEarlierHistory');
    try {
      await c.show();
      const { tree } = await charts(c);
      expect(spy).not.toHaveBeenCalled();
      expect(flat(tree)).not.toContain('earlier monitor');
    } finally { spy.mockRestore(); }
  });

  it('an earlier board that cannot be read says so', async () => {
    const c = await mergedCar('char0003');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 400 * H, { tempC: 33 })] as any);
    const spy = jest.spyOn(loaderModule(), 'loadEarlierHistory').mockImplementation(async () => { throw new Error('test: unreadable'); });
    try {
      await c.show();
      const { tree } = await charts(c);
      expect(flat(tree)).toContain("The earlier monitor's history could not be read");
    } finally { spy.mockRestore(); }
  });

  it('opens the charts at the earlier board\'s first start, past the usual 30 days', async () => {
    const c = await mergedCar('char0004');
    await ownStarts(c.dev, c.bid);
    const first = NOW - 60 * 24 * H;
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, first, { tempC: 33 })] as any);
    const rollups = jest.spyOn(DB, 'listRollups');
    const spy = jest.spyOn(loaderModule(), 'loadEarlierHistory').mockImplementation(async () => earlier(c.oldDev, first) as any);
    try {
      await c.show();
      await charts(c);
      const asked = rollups.mock.calls.filter((call) => call[0] === c.dev).map((call) => call[1]);
      expect(Math.min(...(asked as number[]))).toBeLessThanOrEqual(first);
    } finally { spy.mockRestore(); rollups.mockRestore(); }
  });

  it('asks the 16 MB channel for the update row until the board has been asked', async () => {
    const fw = require('../src/lib/firmwareUpdate') as typeof import('../src/lib/firmwareUpdate');
    const check = jest.spyOn(fw, 'checkForUpdate').mockImplementation(async () => ({ state: 'up_to_date' }) as any);
    try {
      const c = await mergedCar('char0005', { merged: false });
      await ownStarts(c.dev, c.bid);
      await c.show();
      await charts(c);
      expect(check.mock.calls.length).toBeGreaterThan(0);
      expect(check.mock.calls.every((call) => call[1] === 'stable-wifi16')).toBe(true);
    } finally { check.mockRestore(); }
  });

  it('the charge and voltage an earlier board gets equal what the live-board code gives the same rows', async () => {
    const NAME = '441d644f733a_20260929_20261020';
    jest.setSystemTime(fixtureClockS(NAME) * 1000);
    const s = await seedFixture({ DB } as any, NAME);
    const BOARD = NAME.slice(0, 12);
    const vehicle = (await DB.getVehicle(s.vehicleId))!;
    const battery = await DB.currentBattery(s.vehicleId);
    const device = (await DB.getDeviceForVehicle(s.vehicleId))!;
    const health = await vehicleHealth({ vehicle, battery, device });
    const snaps = await DB.listDeviceCalibration(BOARD);
    const base = fixtureStore.getState().fleet[0];
    fixtureStore.setState({
      fleet: [{ ...base, vehicle, battery, device, soh: health.soh, wear: health.wear, crankAnchors: health.crankAnchors, socState: null, lastSample: null,
        chargeInputs: { ...(base as any).chargeInputs, cal: snaps.length ? chargeCalFromSnapshots(snaps as any, BOARD) : null }, earlierBoards: undefined }] as any,
      activeDeviceId: FIX.deviceId, transport: null,
    } as any);
    setParams({ id: s.vehicleId });
    const tree = await mount(React.createElement(R('../src/app/vehicle/[id]')));
    let trend: any[] = [];
    for (let i = 0; i < 30 && trend.length < 2; i++) {
      await openVehicleDisclosures(tree);
      await settle();
      trend = tree.root.findAllByType(TrendChart);
    }
    const socLive = trend.find((x) => x.props.unit === '%' && x.props.gapS != null).props;
    const voltLive = trend.find((x) => x.props.unit !== '%').props;
    const live = { counted: socLive.data, marks: socLive.marks, volts: voltLive.data };
    await unmountAll();
    const listed = await DB.listCranks(BOARD, 100_000);
    const times = listed.map((c) => c.epochS!).filter(Boolean);
    const out = await loaderModule().loadEarlierHistory({
      deviceId: BOARD, batteryIds: [battery!.id], chemistry: battery!.chemistry, ratedAh: battery!.rated_ah, firstCrankS: Math.min(...times),
      lastCrankS: Math.max(...times), untilS: null, zeroed: device.zeroed ?? null,
    }, fixtureClockS(NAME));
    const round = (v: unknown) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v ?? null);
    const pick = (rows: any[], keys: string[]) => rows.map((p) => keys.map((k) => round(p[k])));
    // The live screen opens 30 days back and the fixture is younger than that, so both hold the whole log.
    expect(out.soc.counted.length).toBeGreaterThan(50);
    expect(pick(out.soc.counted, ['t', 'v', 'lo', 'hi', 'tier', 'rollup'])).toEqual(pick(live.counted, ['t', 'v', 'lo', 'hi', 'tier', 'rollup']));
    expect(pick(out.soc.rested, ['t', 'v'])).toEqual(pick(live.marks, ['t', 'v']));
    expect(pick(out.terminal, ['t', 'v', 'lo', 'hi'])).toEqual(pick(live.volts, ['t', 'v', 'lo', 'hi']));
    jest.setSystemTime(NOW * 1000);
  });
});

describe('rests', () => {
  const rest = (stopS: number, hours: number, restV = 12.58): Row[] => {
    const rows: Row[] = [];
    for (let s = 0; s <= 30 * 60; s += 30) rows.push({ epochS: stopS - 30 * 60 + s, volts: 14.1, amps: 20, tempC: 22 + (s % 60) / 60, soc: null });
    for (let s = 60; s <= hours * H; s += 60) rows.push({ epochS: stopS + s, volts: restV + 0.15 * Math.exp(-s / (3 * H)), amps: -0.03, tempC: 22 + (s % 120) / 120, soc: null });
    return rows;
  };
  it('lists an earlier board\'s rests and opens them on that board, and with nothing newer one counts now', async () => {
    const c = await mergedCar('rest0001');
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, rest(NOW - 100 * H, 17) as any);
    await c.show();
    const tree = await mount(React.createElement(R('../src/app/rests/[id]')));
    const text = flat(tree);
    expect(text).toMatch(/\b1 rest\b/);
    expect(text).toContain('The reading that counts now');
    const row = tree.root.findAll((n) => typeof n.props?.onPress === 'function' && /\d\.\d{3} V/.test(textOfInstance(n)))[0];
    const push = require('expo-router').__router.push as jest.Mock;
    push.mockClear();
    await act(async () => { row.props.onPress(); });
    expect(push.mock.calls[0][0]).toMatch(new RegExp(`^/rest/${c.oldDev}:.*\\?vehicle=${c.vid}$`));
  });
  it('the newest rest on either board counts now, with both listed', async () => {
    const c = await mergedCar('rest0002');
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, rest(NOW - 100 * H, 17, 12.3) as any);
    await DB.insertSamples(c.dev, rest(NOW - 30 * H, 17, 12.7) as any);
    await c.show();
    const text = flat(await mount(React.createElement(R('../src/app/rests/[id]'))));
    expect(text).toMatch(/\b2 rests\b/);
    expect(text).toMatch(/The reading that counts now 12\.7\d\d V/);
  });
  it('charts every board\'s rests as one line', async () => {
    const c = await mergedCar('rest0003');
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 400 * H, { tempC: 33 })] as any);
    for (const h of [300, 270, 240]) await DB.insertSamples(c.oldDev, rest(NOW - h * H, 17) as any);
    for (const h of [120, 90, 60]) await DB.insertSamples(c.dev, rest(NOW - h * H, 17) as any);
    await c.show();
    const tree = await mount(React.createElement(R('../src/app/rests/[id]')));
    const charts = tree.root.findAllByType(TrendChart);
    expect(charts).toHaveLength(1);
    expect(charts[0].props.data).toHaveLength(6);
    expect(flat(tree)).not.toContain('earlier monitor');
  });
  it('qualifies an earlier board\'s rest by the earlier battery\'s chemistry', async () => {
    const c = await mergedCar('rest0004', { oldChem: Chemistry.AGM });
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, rest(NOW - 100 * H, 17) as any);
    await c.show();
    const agm = await loadRestsQualified(c.oldDev, { chemistry: Chemistry.AGM, untilEpoch: null });
    const flooded = await loadRestsQualified(c.oldDev, { chemistry: Chemistry.Flooded, untilEpoch: null });
    const agmText = restChargeText(agm.rests[0].best!);
    expect(agmText).not.toBe(restChargeText(flooded.rests[0].best!));
    expect(flat(await mount(React.createElement(R('../src/app/rests/[id]'))))).toContain(agmText!);
  });
  it('a board now on another car lists no rest from after its last start here, and will not open one', async () => {
    const c = await mergedCar('rest0005');
    await DB.createVehicle({ id: 'veh-elsewhere-r', name: 'Elsewhere' });
    await DB.upsertDevice({ device_id: c.oldDev, vehicle_id: 'veh-elsewhere-r', transport: 'ble', last_seen_at: NOW });
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, rest(NOW - 100 * H, 17) as any);
    const later = await loadRestsQualified(c.oldDev, { chemistry: Chemistry.Flooded, untilEpoch: null });
    expect(later.rests.length).toBeGreaterThan(0);
    await c.show();
    expect(flat(await mount(React.createElement(R('../src/app/rests/[id]'))))).toContain('No resting readings yet');
    setParams({ id: `${c.oldDev}:${later.rests[0].id}`, vehicle: c.vid });
    expect(flat(await mount(React.createElement(R('../src/app/rest/[id]'))))).toContain('Rest not found');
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
  it('a board on a listed car is that car\'s to show, whichever vehicle is listed first', async () => {
    const c = await mergedCar('trip0003');
    await DB.createVehicle({ id: 'veh-other-t', name: 'Other car' });
    await DB.upsertDevice({ device_id: c.oldDev, vehicle_id: 'veh-other-t', transport: 'ble', last_seen_at: NOW });
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 100 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, [...drive(NOW - 100 * H), ...drive(NOW - 90 * H), ...drive(NOW - 80 * H)] as any);
    await c.show();
    const target = fixtureStore.getState().fleet[0] as any;
    const other = { ...target, vehicle: { ...target.vehicle, id: 'veh-other-t', name: 'Other car' }, earlierBoards: undefined,
      device: { ...target.device, device_id: c.oldDev, vehicle_id: 'veh-other-t' } };
    const seen: string[] = [];
    for (const fleet of [[target, other], [other, target]]) {
      fixtureStore.setState({ fleet } as any);
      seen.push(await list());
    }
    expect(seen[0]).toContain('3 drives');
    expect(seen[0]).toContain('Other car');
    expect(seen[1]).toContain('3 drives');
    expect(seen[1]).toContain('Other car');
  });
  it('each drive carries its own board\'s caveat, so two caveats under one name never need dating (E47)', async () => {
    const c = await mergedCar('trip0004', { oldZeroed: 1, oldAh: 80 });
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 100 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, drive(NOW - 100 * H) as any);
    await DB.insertSamples(c.dev, drive(NOW - 20 * H) as any);
    await DB.insertCranks(c.dev, { id: c.bid, startEpoch: null }, [crankAt(1, NOW - 20 * H, { tempC: 33 })] as any);
    await c.show();
    const text = await render(React.createElement(R('../src/app/(tabs)/trips')));
    expect(text).not.toContain('(earlier monitor)');
    // RE-PINNED by E47 (Chris, 2026-12-02: the amber "Amp-hours are approximate" card, "Can you also remove this"): the
    // list-level card dated the earlier board's line ("Car trip0004: Drives on ..."). Each drive now has its own
    // caveat under its Details, beside its own date, so neither board's caveat can be read as the other's.
    expect(text).not.toContain('Amp-hours are approximate');
    expect(text).not.toMatch(/Car trip0004: Drives on /);
    expect(text.match(/About these numbers This monitor/g)).toHaveLength(2);
  });
  describe('a zeroed earlier board beside a live board that never was', () => {
    const setup = async (tag: string) => {
      const c = await mergedCar(tag, { oldZeroed: 1 });
      const d = await DB.db();
      await d.runAsync('INSERT INTO device_calibration (device_id, read_at, calibrated_at, volts_calibrated, zeroed) VALUES (?,?,?,?,?)',
        [c.oldDev, NOW - 500 * H, NOW - 500 * H, 1, 1]);
      await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 100 * H, { tempC: 33 })] as any);
      await DB.insertSamples(c.oldDev, drive(NOW - 100 * H) as any);
      await c.show();
      return c;
    };
    it('the drive list judges the drive by its own board', async () => {
      await setup('trip0005');
      expect(await render(React.createElement(R('../src/app/(tabs)/trips')))).not.toContain('has never been zeroed');
    });
    it('and so does the drive itself', async () => {
      const c = await setup('trip0006');
      const { deriveTrips } = require('../src/domain/trips') as typeof import('../src/domain/trips');
      const [trip] = deriveTrips(c.oldDev, await DB.listSamples(c.oldDev, 0), await DB.listCranks(c.oldDev, 10, null), {});
      setParams({ id: `${c.oldDev}:${trip.startedAt}` });
      const text = await render(React.createElement(R('../src/app/trip/[id]')));
      expect(text).toContain('min');
      expect(text).not.toContain('has never been zeroed');
    });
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

describe('the End of life card waits for a headline', () => {
  it('a single start fills a resistance and no band: no verdict from it', async () => {
    const c = await mergedCar('eolg0001', { merged: false });
    await DB.insertCranks(c.dev, { id: c.bid, startEpoch: null }, [crankAt(1, NOW - 20 * H, { vMin: 6.5, rInt: 0.0075, tempC: 33 })] as any);
    const h = await vehicleHealth({ vehicle: (await DB.getVehicle(c.vid))!, battery: await DB.currentBattery(c.vid), device: (await DB.getDeviceForVehicle(c.vid))! });
    expect(h.soh?.band).toBe('unknown');
    expect(h.eol).toBeNull();
  });
});

describe('no health range on screen (E21)', () => {
  const wideQ = (value: number, lo: number, hi: number) => ({
    quantity: 'health_pct', value: null, lo: null, hi: null, tier: 'withheld', caps: [], terms: [], reason: 'range wider than the Rough bar',
    unlocks: [], wideRangeFigure: { value, lo, hi },
  });
  it('the vehicle screen and My Vehicles show the number and not its range', async () => {
    const c = await mergedCar('rang0001', { merged: false });
    await ownStarts(c.dev, c.bid);
    const soh = {
      soh: 0.47, sohByArrhenius: null, confidence: 0.3, resistance: 0.00543, estimatedCca: 417, basis: 'rated', band: 'threshold', headlineSet: 'all-grade',
      caption: 'from measurement-grade starts', precisionLo: 0.44, precisionHi: 0.48, coverage: 0.875, asOfEpochS: NOW - 16 * H, segment: 'C',
      q: wideQ(46.7, 1.9, 76.5), factors: [], subsets: { rested: { n: 0, seqs: [] }, all: { n: 4, seqs: [4, 3, 2, 1] }, restarts: { n: 0, seqs: [] } },
    };
    await c.show({ soh });
    setParams({ id: c.vid });
    const vehicle = await render(React.createElement(R('../src/app/vehicle/[id]')));
    expect(vehicle).toContain('45%');
    expect(vehicle).not.toMatch(/Range 0–80/);
    expect(vehicle).not.toContain('0–80%');
    const home = await render(React.createElement(R('../src/app/(tabs)/index')));
    expect(home).toContain('45%');
    expect(home).not.toContain('0–80%');
  });
});
