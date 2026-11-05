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
import { measurementRefusal } from '../src/domain/sohEstimation';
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
    return {
      ...base,
      vehicle: { ...base.vehicle, id: vid, name: `Car ${tag}` },
      battery: { ...base.battery, id: bid, vehicle_id: vid, device_id: dev, rated_cca: 640, rated_ah: 50 },
      device: { ...base.device, device_id: dev, vehicle_id: vid, firmware: '0.39.0', peripheral_id: `p-${dev}` },
      soh: null, socState: null, lastSample: null, crankAnchors: [],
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
    // Only live-board starts feed health, so the caption does not say every point does.
    expect(text).toContain("the figure itself uses only this monitor's starts");
    expect(text).not.toContain('Each point is one start the health figure uses');
    const chart = (await mount(React.createElement(R('../src/app/history/[id]')))).root.findByType(ResistanceChart);
    const breaks = chart.props.points.filter((p: any) => p.breakBefore);
    expect(breaks).toHaveLength(1);
    expect(breaks[0].seq).toBe(1);
    const alone = await mergedCar('hist0003', { merged: false });
    await ownStarts(alone.dev, alone.bid);
    await alone.show();
    const lone = await render(React.createElement(R('../src/app/history/[id]')));
    expect(lone).not.toContain('monitor itself changed');
    expect(lone).toContain('Each point is one start the health figure uses');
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
    expect(text).toContain("it fails the health figure's checks");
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

  it('offers "Get graph" only on the live board, and a trace on one board does not mark the same seq on another', async () => {
    const c = await mergedCar('hist0008');
    await DB.insertCranks(c.dev, { id: c.bid, startEpoch: null }, [crankAt(1, NOW - 20 * H, { vMin: 8.4 })] as any);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { vMin: 8.1 }), crankAt(2, NOW - 201 * H, { vMin: 8.2 })] as any);
    await DB.saveWaveform(c.oldDev, 1, [{ tMs: 0, volts: 12, amps: 0 }, { tMs: 1, volts: 8, amps: -800 }] as any);
    await c.show();
    const count = (t: string, w: string) => t.split(w).length - 1;
    const idle = flat(await mount(React.createElement(R('../src/app/history/[id]'))));
    expect(count(idle, 'Graph')).toBe(1);
    expect(count(idle, 'Get graph')).toBe(0);
    await c.show();
    fixtureStore.setState({ activeDeviceId: c.dev, connection: { ...fixtureStore.getState().connection, phase: 'ready' }, transport: {} } as any);
    const live = flat(await mount(React.createElement(R('../src/app/history/[id]'))));
    expect(count(live, 'Get graph')).toBe(1);
  });

  it('fails closed when an earlier board\'s anchors cannot be read: no chart, no R, as with unread marks', async () => {
    const c = await mergedCar('hist0009');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 200 * H, { tempC: 33 })] as any);
    await c.show();
    const real = DB.listOcv;
    const spy = jest.spyOn(DB, 'listOcv').mockImplementation(async (d: string, ...rest: any[]) => {
      if (d === c.oldDev) throw new Error('test: no anchors');
      return (real as any)(d, ...rest);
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
    });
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
    // The live board's anchor would lift it, in the summary as the store builds it.
    await c.show({ crankAnchors: [{ epochS: at - 3600, volts: 12.65, tempC: 30, restedS: 12 * H, tempValid: true }] });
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

describe('the vehicle screen\'s charts', () => {
  const earlier = (deviceId: string, t0: number) => ({
    deviceId,
    soc: { counted: [{ t: t0, v: 80 }, { t: t0 + H, v: 81 }], rested: [{ t: t0 + 2 * H, v: 82, volts: 12.6, settled: true }], longestUnanchoredH: 30 },
    soh: [{ t: t0, soh: 0.5 }, { t: t0 + H, soh: 0.51 }],
    terminal: [{ t: t0, v: 12.6 }, { t: t0 + H, v: 12.7 }, { t: t0 + 2 * H, v: 12.8 }],
    resistance: [{ t: t0, v: 5.4, u: 0.1, segment: `${deviceId}:C`, restClass: 'rested', seq: 1 }, { t: t0 + H, v: 5.5, u: 0.1, segment: `${deviceId}:C`, restClass: 'restart', seq: 2 }],
    gaps: [], frozenLeftOut: 4, restedDays: 16, restedSpanDays: 28,
  });
  const charts = async (c: { vid: string }) => {
    setParams({ id: c.vid });
    const tree = await mount(React.createElement(R('../src/app/vehicle/[id]')));
    await openVehicleDisclosures(tree);
    await settle();
    return { tree, trend: tree.root.findAllByType(TrendChart), resistance: tree.root.findAllByType(ResistanceChart) };
  };
  const loaderModule = () => require('../src/lib/earlierBoardHistory') as typeof import('../src/lib/earlierBoardHistory');

  it('charge, health, voltage and resistance all carry the earlier board\'s points, with a break at the hand-over', async () => {
    const c = await mergedCar('char0001');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 400 * H, { tempC: 33 })] as any);
    const t0 = NOW - 400 * H;
    const spy = jest.spyOn(loaderModule(), 'loadEarlierHistory').mockImplementation(async () => earlier(c.oldDev, t0) as any);
    try {
      await c.show();
      const { tree, trend, resistance } = await charts(c);
      const byUnit = (u: string | undefined, pick: (d: any[]) => boolean) => trend.find((x) => x.props.unit === u && pick(x.props.data));
      const soc = byUnit('%', (d) => d.some((p) => p.v === 80));
      expect(soc?.props.data.map((p: any) => p.t).slice(0, 2)).toEqual([t0, t0 + H]);
      expect(soc?.props.marks.some((m: any) => m.t === t0 + 2 * H)).toBe(true);
      const soh = byUnit('%', (d) => d.some((p) => p.v === 50));
      expect(soh?.props.data.length).toBeGreaterThanOrEqual(2);
      const volts = trend.find((x) => x.props.data.some((p: any) => p.v === 12.8 && p.t === t0 + 2 * H));
      expect(volts).toBeDefined();
      expect(resistance.length).toBeGreaterThan(0);
      const pts = resistance[0].props.points;
      expect(pts[0].t).toBe(t0);
      expect(pts.filter((p: any) => p.breakBefore).length).toBeGreaterThanOrEqual(1);
      const text = flat(tree);
      expect(text).toContain('Internal resistance over time');
      expect(text).toContain('two monitors are two rulers');
      expect(text).toContain('The earlier monitor had 16 days of rested starts over 28 days');
      expect(spy).toHaveBeenCalled();
      expect(spy.mock.calls[0][0].deviceId).toBe(c.oldDev);
    } finally { spy.mockRestore(); }
  });

  it('a board with nothing merged asks for nothing and says nothing about monitors', async () => {
    const c = await mergedCar('char0002', { merged: false });
    await ownStarts(c.dev, c.bid);
    const spy = jest.spyOn(loaderModule(), 'loadEarlierHistory');
    try {
      await c.show();
      const { tree } = await charts(c);
      expect(spy).not.toHaveBeenCalled();
      const text = flat(tree);
      expect(text).not.toContain('two monitors are two rulers');
      expect(text).not.toContain('The earlier monitor had');
    } finally { spy.mockRestore(); }
  });

  it('an earlier board that cannot be read says so, and the live board\'s charts stay', async () => {
    const c = await mergedCar('char0003');
    await ownStarts(c.dev, c.bid);
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 400 * H, { tempC: 33 })] as any);
    const spy = jest.spyOn(loaderModule(), 'loadEarlierHistory').mockImplementation(async () => { throw new Error('test: unreadable'); });
    try {
      await c.show();
      const { tree, resistance } = await charts(c);
      expect(flat(tree)).toContain("The earlier monitor's history could not be read");
      expect(resistance[0]?.props.points.every((p: any) => p.segment.startsWith(`${c.dev}:`))).toBe(true);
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
      expect(check.mock.calls[0][0]).toBe('0.39.0');
    } finally { check.mockRestore(); }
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
  it('charts each board on its own, never one line through two rulers', async () => {
    const c = await mergedCar('rest0003');
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 400 * H, { tempC: 33 })] as any);
    for (const h of [300, 270, 240]) await DB.insertSamples(c.oldDev, rest(NOW - h * H, 17) as any);
    for (const h of [120, 90, 60]) await DB.insertSamples(c.dev, rest(NOW - h * H, 17) as any);
    await c.show();
    const tree = await mount(React.createElement(R('../src/app/rests/[id]')));
    const charts = tree.root.findAllByType(TrendChart);
    expect(charts).toHaveLength(2);
    expect(charts.map((x) => x.props.data.length)).toEqual([3, 3]);
    expect(charts[0].props.data[0].t).toBeGreaterThan(charts[1].props.data[2].t);
    expect(flat(tree)).toContain('The reading that counted on an earlier monitor');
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
  it('labels the caveat for each board, and each drive under its own board\'s zero state', async () => {
    const c = await mergedCar('trip0004', { oldZeroed: 1, oldAh: 80 });
    await DB.insertCranks(c.oldDev, { id: c.oldBid, startEpoch: null }, [crankAt(1, NOW - 100 * H, { tempC: 33 })] as any);
    await DB.insertSamples(c.oldDev, drive(NOW - 100 * H) as any);
    await DB.insertSamples(c.dev, drive(NOW - 20 * H) as any);
    await DB.insertCranks(c.dev, { id: c.bid, startEpoch: null }, [crankAt(1, NOW - 20 * H, { tempC: 33 })] as any);
    await c.show();
    const text = await render(React.createElement(R('../src/app/(tabs)/trips')));
    expect(text).toContain('Car trip0004 (earlier monitor):');
    expect(text).toMatch(/Car trip0004: /);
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
