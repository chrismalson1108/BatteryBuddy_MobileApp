/**
 * OPEN_WORK E45 A3 (Chris, 2026-11-20): after a battery swap the vehicle's charge, health and resistance charts still
 * show every battery, each graded on its own, not joined across the swap, with a "New battery" marker. Rendered on the
 * real vehicle and history screens over the real database layer, seeded with Luke's Camry's REAL rows
 * (test-utils/lukeSwap.ts: the old battery d836d453 to 2026-11-16 18:56:02Z, the new c6a66965 from then; the two
 * earlier boards merged in).
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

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
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';
import { vehicleHealth } from '../src/state/fleetHealth';
import { batteryChargeFromS } from '../src/domain/shownCharge';
import { ResistanceChart } from '../src/ui/ResistanceChart';
import { TrendChart } from '../src/ui/charts';
import { fixtureStore, resetFixture } from '../test-utils/storeFixture';
import { LUKE, loadLukeSwap, seedLukeSwap } from '../test-utils/lukeSwap';
// Dates in labels are the phone's local dates (review N4): the expected words are built the same way, so these pass in any zone.
const DAY = (t: number) => new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });


const NOW_S = 1795186800; // 2026-11-20 15:00Z, the pull
const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };
function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function settle() {
  for (let i = 0; i < 40; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise<void>((r) => setImmediate(r)); });
  }
}
let tree: ReactTestRenderer | null = null;
async function mount(el: React.ReactElement): Promise<ReactTestRenderer> {
  if (tree) { const t = tree; await act(async () => { t.unmount(); }); }
  await act(async () => { tree = TestRenderer.create(el); });
  await settle();
  return tree as unknown as ReactTestRenderer;
}
const R = (m: string) => require(m).default;

async function show() {
  const vehicle = (await DB.getVehicle(LUKE.vehicle))!;
  const battery = await DB.currentBattery(LUKE.vehicle);
  const device = (await DB.getDeviceForVehicle(LUKE.vehicle))!;
  const earlierBoards = await DB.earlierBoardsForVehicle(LUKE.vehicle);
  const health = await vehicleHealth({ vehicle, battery, device });
  const base = fixtureStore.getState().fleet[0];
  fixtureStore.setState({
    fleet: [{ ...base, vehicle, battery, device, soh: health.soh, socState: null, lastSample: null, crankAnchors: health.crankAnchors,
      // As refreshFleet carries them (store.ts): the headline's learned reference, the withheld end-of-life reason, the charge boundary.
      learnedReference: health.learnedReference, eolWithheld: health.eolWithheld,
      chargeFromS: battery ? batteryChargeFromS(battery.installed_at, await DB.attributionStart(battery.id, vehicle.id)) : null,
      earlierBoards: earlierBoards.length ? earlierBoards : undefined }] as any,
    activeDeviceId: null, transport: null,
  } as any);
  setParams({ id: LUKE.vehicle });
}

beforeAll(async () => {
  for (const m of ['../src/app/vehicle/[id]', '../src/app/history/[id]', '../src/app/crank/[id]']) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(NOW_S * 1000);
  resetFixture();
  await seedLukeSwap(DB, loadLukeSwap());
}, 240_000);
afterEach(async () => { if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); } jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

const markerLines = (t: ReactTestRenderer) => t.root.findAll((n) => n.props?.testID === 'chart-battery-marker' && n.props?.x1 != null)
  .filter((n, i, a) => a.findIndex((m) => m.props === n.props) === i);
const chartById = (t: ReactTestRenderer, id: string) => t.root.findAllByType(TrendChart).find((c) => c.props.testID === id);
const flat = (t: ReactTestRenderer) => textOf(t.toJSON()).replace(/\s+/g, ' ');
const SWAP = LUKE.removedS;
const MARKER = { t: SWAP, batteryId: LUKE.newBattery, label: `New battery · ${DAY(LUKE.removedS)}` };
const OLD_LABEL = `Battery 1 (${DAY(1685638800)} to ${DAY(LUKE.removedS)})`;
const NEW_LABEL = `Current battery (since ${DAY(LUKE.removedS)})`;
/** #36 and #37: stamped with the OLD battery, made on the new one (E44). */
const T36 = [1794855393, 1794855412];

async function vehicleScreen(): Promise<ReactTestRenderer> {
  resetFixture();
  await show();
  const t = await mount(React.createElement(R('../src/app/vehicle/[id]')));
  await openVehicleDisclosures(t);
  await settle();
  return t;
}

describe('Luke v2.2 after its 2026-11-16 battery swap: the vehicle screen', () => {
  it('health over time keeps the old battery\'s record, marks the new battery, and draws nothing it has not graded', async () => {
    const t = await vehicleScreen();
    const soh = chartById(t, 'vehicle-soh-chart');
    // Before E45 A3 this chart was not drawn at all: the new battery has no graded health yet, and the old one's 53
    // points went with the swap.
    expect(soh).toBeDefined();
    expect(soh!.props.markers).toEqual([MARKER]);
    const data = soh!.props.data as any[];
    expect(data.length).toBeGreaterThan(40);
    expect(data.every((p) => p.label === OLD_LABEL && p.t < SWAP)).toBe(true);
    // Every point carries its qualified figure for a tap (the E12 wide figure here, as the headline showed it).
    expect(data.every((p) => /^Health /.test(p.detail))).toBe(true);
    const text = flat(t);
    expect(text).toContain(`This car has had 2 batteries; the dashed line marks the new battery fitted ${DAY(LUKE.removedS)}.`);
    expect(text).toContain(`${NEW_LABEL} has no health figure yet, so its stretch is empty.`);
    // The marker is drawn on all four charts (charge, health, resistance, terminal voltage).
    const charts = [...t.root.findAllByType(TrendChart), ...t.root.findAllByType(ResistanceChart)];
    expect(charts).toHaveLength(4);
    for (const c of charts) {
      expect(c.props.markers).toEqual([MARKER]);
      expect(c.findAll((n) => n.props?.testID === 'chart-battery-marker').length).toBeGreaterThan(0);
    }
  });

  it('charge over time: the old battery\'s line ends at the swap; the new one\'s count, still on the old anchor, is not drawn (review S1)', async () => {
    const t = await vehicleScreen();
    const soc = chartById(t, 'vehicle-soc-chart')!;
    expect(soc.props.markers).toEqual([MARKER]);
    const data = soc.props.data as any[];
    const old = data.filter((p) => p.label === OLD_LABEL);
    expect(old.length).toBeGreaterThan(10);
    expect(old.every((p) => p.t + 3600 <= LUKE.installedS)).toBe(true);
    // The log in the fixture ends 11-17 16:00Z, before the new battery's first own re-anchor (11-17 18:39Z): every one
    // of its hours is the board's count still anchored on the OLD battery's 11-15 rest - the headline refuses it, and
    // the chart no longer draws it as the new battery's charge.
    expect(data.filter((p) => p.label === NEW_LABEL)).toEqual([]);
    const text = flat(t);
    expect(text).toMatch(/\d+ hours after a battery change are not drawn: the monitor's count was still anchored on the previous battery's resting reading/);
    expect(text).toContain("a new battery's line starts only once the count is re-anchored on a resting reading of its own");
    // Its own resting readings after the swap are its dots.
    const marks = (soc.props.marks ?? []) as any[];
    expect(marks.filter((m) => m.t >= SWAP).every((m) => m.label === NEW_LABEL)).toBe(true);
    expect(marks.filter((m) => m.t < LUKE.installedS).every((m) => m.label === OLD_LABEL)).toBe(true);
  });

  it('resistance over time: both batteries, each on its side, broken at the swap, #36/#37 on neither', async () => {
    const t = await vehicleScreen();
    const r = t.root.findAllByType(ResistanceChart)[0];
    expect(r.props.markers).toEqual([MARKER]);
    const pts = r.props.points as any[];
    const old = pts.filter((p) => p.batteryId === LUKE.oldBattery);
    const fresh = pts.filter((p) => p.batteryId === LUKE.newBattery);
    // Before E45 A3: the 10 new-battery starts only.
    expect(old.length).toBeGreaterThan(50);
    expect(fresh.length).toBe(10);
    expect(old.every((p) => p.t < SWAP) && fresh.every((p) => p.t >= SWAP)).toBe(true);
    expect(pts.filter((p) => p.batteryBreak).map((p) => p.t)).toEqual([fresh[0].t]);
    expect(pts.some((p) => T36.includes(p.t))).toBe(false);
  });

  it('a failed read of the earlier batteries leaves the current battery\'s charts and says so', async () => {
    const spy = jest.spyOn(DB, 'batteryHistory').mockRejectedValue(new Error('read failed'));
    try {
      const t = await vehicleScreen();
      expect(flat(t)).toContain("This car's earlier batteries could not be read, so these charts show the current battery only.");
      expect(markerLines(t)).toHaveLength(0);
      expect(chartById(t, 'vehicle-soh-chart')).toBeUndefined();
    } finally { spy.mockRestore(); }
  });
});

describe('E45 B1: each battery is graded on the reference it had (A2\'s learned new-battery reference)', () => {
  it('the current battery\'s chart input carries the headline\'s learned reference; the old battery (no predecessor) has none', async () => {
    const H = require('../src/domain/history') as typeof import('../src/domain/history');
    const spy = jest.spyOn(H, 'batterySohInput');
    try {
      const t = await vehicleScreen();
      const health = fixtureStore.getState().fleet[0];
      // The headline learned R_new = 4.756 mOhm from #41/#42/#43/#46/#48 (A2, on these rows with their annotations).
      expect(health.learnedReference?.seqs).toEqual([41, 42, 43, 46, 48]);
      expect(health.learnedReference!.r25 * 1000).toBeCloseTo(4.756, 3);
      const calls = spy.mock.calls.map(([b, a]) => ({ id: b.id, learned: a.learnedReference ?? null }));
      const cur = calls.filter((c) => c.id === LUKE.newBattery);
      expect(cur.length).toBeGreaterThan(0);
      for (const c of cur) expect(c.learned).toEqual(health.learnedReference);
      const old = calls.filter((c) => c.id === LUKE.oldBattery);
      expect(old.length).toBeGreaterThan(0);
      for (const c of old) expect(c.learned).toBeNull();
      // And what is drawn for the current battery is sohHistory on that input: on these rows the headline has too few
      // rested starts for a band at any start (A2: "the provisional figure carries the basis"), so - learned or rated -
      // the history draws no point for it, and says why.
      const soh = t.root.findAllByType(TrendChart).find((c) => c.props.testID === 'vehicle-soh-chart')!;
      expect((soh.props.data as any[]).filter((p) => p.label === NEW_LABEL)).toEqual([]);
    } finally { spy.mockRestore(); }
  });
});

describe('Luke v2.2 after its battery swap: the start history', () => {
  it('lists and charts both batteries, each start labelled with its battery when it is not the current one', async () => {
    resetFixture();
    await show();
    const t = await mount(React.createElement(R('../src/app/history/[id]')));
    const r = t.root.findAllByType(ResistanceChart)[0];
    expect(r.props.markers).toEqual([MARKER]);
    const pts = r.props.points as any[];
    expect(pts.filter((p) => p.batteryId === LUKE.oldBattery).length).toBeGreaterThan(50);
    expect(pts.filter((p) => p.batteryId === LUKE.newBattery)).toHaveLength(10);
    expect(pts.filter((p) => p.batteryBreak)).toHaveLength(1);
    await openVehicleDisclosures(t);
    await settle();
    expect(flat(t)).toContain(`This car has had 2 batteries; the dashed line marks the new battery fitted ${DAY(LUKE.removedS)}.`);
    // The list holds both batteries' starts (it is virtualised, so read its data), newest first.
    const { FlatList } = require('react-native');
    const list = t.root.findByType(FlatList);
    const rows = list.props.data as any[];
    const oldRows = rows.filter((c) => c.batteryId === LUKE.oldBattery);
    expect(oldRows.length).toBeGreaterThan(100);
    expect(rows.filter((c) => c.batteryId === LUKE.newBattery)).toHaveLength(12);
    expect(rows.some((c) => c.deviceId === LUKE.board && (c.seq === 36 || c.seq === 37))).toBe(false);
    // An old battery's row says whose it is; the current battery's does not.
    const rowText = (item: any) => {
      let r: ReactTestRenderer;
      act(() => { r = TestRenderer.create(list.props.renderItem({ item, index: 0 })); });
      const out = flat(r!);
      act(() => { r!.unmount(); });
      return out;
    };
    expect(rowText(oldRows[0])).toContain(OLD_LABEL);
    expect(rowText(rows[0])).not.toContain('Battery 1');
  });
});

describe('Luke v2.2 after its battery swap: an earlier battery\'s start opened from the history (review S7)', () => {
  it('is graded with ITS battery\'s chemistry and anchors - the ones the chart plotted it with', async () => {
    resetFixture();
    await show();
    // The history row routes with the battery it belongs to.
    const h = await mount(React.createElement(R('../src/app/history/[id]')));
    const { FlatList } = require('react-native');
    const list = h.root.findByType(FlatList);
    const row32 = (list.props.data as any[]).find((c) => c.deviceId === LUKE.board && c.seq === 32);
    expect(row32.batteryId).toBe(LUKE.oldBattery);
    let r: ReactTestRenderer;
    act(() => { r = TestRenderer.create(list.props.renderItem({ item: row32, index: 0 })); });
    const card = r!.root.findAll((n) => typeof n.props?.onPress === 'function')[0];
    const push = require('expo-router').__router.push as jest.Mock;
    push.mockClear();
    act(() => { card.props.onPress(); });
    expect(push).toHaveBeenCalledWith(`/crank/${LUKE.board}:32?vehicle=${LUKE.vehicle}&battery=${LUKE.oldBattery}`);
    act(() => { r!.unmount(); });
    // #32 (11-16 00:15Z, 8 °C) - plotted on the old battery's resistance line.
    const plotted = (h.root.findAllByType(ResistanceChart)[0].props.points as any[]).some((p) => p.batteryId === LUKE.oldBattery && p.seq === 32);
    expect(plotted).toBe(true);
    const open = async (params: Record<string, string>) => {
      setParams(params);
      const t = await mount(React.createElement(R('../src/app/crank/[id]')));
      await settle();
      // E46 A.8.3: "How this was measured" is a closed row on a phone; both assertions read the opened screen.
      await openVehicleDisclosures(t);
      await settle();
      return flat(t);
    };
    const asOld = await open({ id: `${LUKE.board}:32`, vehicle: LUKE.vehicle, battery: LUKE.oldBattery });
    const asCurrent = await open({ id: `${LUKE.board}:32`, vehicle: LUKE.vehicle });
    expect(asOld).not.toContain('Not a health measurement');
    // Graded with the CURRENT battery's anchors (all after the swap) it is refused: what the screen used to say.
    expect(asCurrent).toContain('Not a health measurement');
  });
});
