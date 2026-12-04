/**
 * A PARTLY RECORDED record on every screen that lists or summarises a start (sohEstimation.partlyRecorded).
 *
 * Luke's board 1c8f5733cfae, 2026-11-10 15:50: #12 a normal start, #13 2.25 s later the tail of a second
 * starter-size draw the monitor resumed sampling part-way through (flags 0xd44e, LOST_LOG2 class 13). Chris saw
 * #13 listed as an ordinary start with an 11.38 V dip and called it wrong. Each case renders the screen with both
 * records (their real values; seq 12 / 13 rather than the re-keyed stored keys, except one drive case: a re-keyed
 * key is negative, so it changes the ORDER as well as the label - the drive named #13 its start) and
 * asserts that #13 reads "Partly recorded", is still listed, and is never given an 11.38 V dip or an R; #12 is the
 * control and keeps its figures. IN-SAMPLE PINS on those two records. #13's trace (TAIL_13), its class-4 copy and
 * its NO_START variant are synthetic.
 *
 * A smoke test like screenHonestyB55.screens.test.tsx: the router, the radio and the cloud are mocked.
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
import { CFlag, Chemistry, type CrankEvent, type WaveformPoint } from '../src/device/contract';
import { rekeyedSeq } from '../src/domain/crankKey';
import { PARTLY_RECORDED_TEXT } from '../src/domain/estimation';
import { Card, Pill } from '../src/ui/components';
import { lightTheme } from '../src/ui/theme';
import { fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function settle() {
  for (let i = 0; i < 14; i++) {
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
async function mount(el: React.ReactElement, open = true): Promise<ReactTestRenderer> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  const r = tree as unknown as ReactTestRenderer;
  mounted.add(r);
  await settle();
  if (open) {
    await openVehicleDisclosures(r);
    await settle();
  }
  return r;
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');
/** The text under one node of the tree (a card), whitespace-collapsed. */
const textIn = (n: ReactTestInstance | string): string =>
  (typeof n === 'string' ? n : n.children.map(textIn).join(' ')).replace(/\s+/g, ' ');
/**
 * The PILLS labelled `label` under `node`, each as its colour. Not the text: "Partly recorded" is also the
 * section summary and the start of the sentence, so a text match passes with the pill gone.
 */
const pillsIn = (node: ReactTestInstance, label: string) =>
  node.findAll((n) => n.type === Pill && n.props.label === label).map((n) => n.props.color);

const ROUTES = [
  '../src/app/vehicle/[id]', '../src/app/crank/[id]', '../src/app/history/[id]', '../src/app/trip/[id]', '../src/app/(tabs)/trips',
];

const NOW = Math.floor(Date.now() / 1000);
const H = 3600;

/** #12 and #13 as stored (crank_events, 2026-11-10 15:50 CST), at `at` and 2 s later. */
const START_12 = (at: number, seq = 12): CrankEvent => ({
  seq, uptimeMs: 132640, epochS: at,
  vRest: 12.701275, vMin: 8.163, iPeak: -877.299988, durationMs: 1139, rInt: 0.005175, ccaEst: 1063, tempC: 29.13,
  sampleCount: 4443, flags: 0x4446, bucketMs: 0.256, prePoints: 976, vMax: 13.51611, iMax: 65.098862,
  iAtVmin: -877.299988, tVminMs: -4, tIpeakMs: -4, tRecoverMs: 618, tCatchMs: 626,
});
const PARTIAL_13 = (at: number, seq = 13): CrankEvent => ({
  seq, uptimeMs: 134894, epochS: at,
  vRest: 11.444347, vMin: 11.38, iPeak: -146, durationMs: 588, rInt: 0.005179, ccaEst: 819, tempC: 29.19,
  sampleCount: 2297, flags: 0xd44e, bucketMs: 0.256, prePoints: 336, vMax: 13.488577, iMax: 63.019615,
  iAtVmin: -146, tVminMs: -76, tIpeakMs: -76, tRecoverMs: 60, tCatchMs: 91,
});

/**
 * A #13-like trace on the record's own grid (getWaveform rebuilds tMs = (i - prePoints) * bucketMs): the 336
 * pre-trigger points read part-way through the draw at its 11.44 V "rest", then the tail it recorded up to the
 * catch at 91 ms - the 356 points the sustained mean reads, held near 12.16 V as the real tail was, alternating
 * 12.10 / 12.22 V so its mean (12.16) and its lowest (12.10) differ - then the alternator to 588 ms.
 */
const TAIL_13 = (): WaveformPoint[] => {
  const bucket = 0.256;
  const pre = 336;
  const pts: WaveformPoint[] = [];
  for (let i = 0; i < pre + Math.round(588 / bucket); i++) {
    const tMs = Math.round((i - pre) * bucket * 1000) / 1000;
    if (tMs < 0) pts.push({ tMs, volts: 11.444, amps: -133 });
    else if (tMs < 91) pts.push({ tMs, volts: i % 2 ? 12.22 : 12.1, amps: -140 });
    else pts.push({ tMs, volts: 13.4, amps: 50 });
  }
  return pts;
};

/** A vehicle of its own: rows in SQLite, and a fleet summary the screens read (the default fixture's, re-keyed). */
async function addVehicle(dev: string): Promise<{ vid: string; summary: any }> {
  const vid = `veh-${dev}`;
  const bid = `bat-${dev}`;
  const base = fixtureStore.getState().fleet[0];
  await DB.createVehicle({ id: vid, name: `Car ${dev}` });
  await DB.createBattery({ id: bid, vehicle_id: vid, device_id: dev, chemistry: Chemistry.Flooded, rated_cca: 625, rated_ah: 55, installed_at: NOW - 200 * 86400 });
  await DB.upsertDevice({ device_id: dev, vehicle_id: vid, firmware: '0.46.0', hardware: 'V2', transport: 'ble', peripheral_id: `p-${dev}`, last_seen_at: NOW, zeroed: 0 });
  const summary = {
    ...base,
    vehicle: { ...base.vehicle, id: vid, name: `Car ${dev}` },
    battery: { ...base.battery, id: bid, vehicle_id: vid, device_id: dev, rated_cca: 625, rated_ah: 55 },
    device: { ...base.device, device_id: dev, vehicle_id: vid, firmware: '0.46.0', peripheral_id: `p-${dev}` },
    soh: null, socState: null, lastSample: null,
  };
  return { vid, summary };
}
function only(summary: any) {
  fixtureStore.setState({ fleet: [summary], activeDeviceId: 'none-connected', transport: null });
}
async function withBothStarts(dev: string, at: number): Promise<{ vid: string; summary: any }> {
  const v = await addVehicle(dev);
  await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [START_12(at), PARTIAL_13(at + 2)]);
  only(v.summary);
  return v;
}

beforeAll(async () => {
  for (const m of ROUTES) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 240_000);
beforeEach(() => { resetFixture(); setParams({}); });
afterEach(async () => { await unmountAll(); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

describe('the vehicle screen', () => {
  it('the last start is "Partly recorded", not an 11.38 V dip, and its card gives no dip, draw or resistance', async () => {
    const { vid } = await withBothStarts('partrec00001', NOW - 5 * H);
    setParams({ id: vid });
    const V = require('../src/app/vehicle/[id]').default;
    // Closed first: the section row's summary is what shows without opening anything.
    const closed = await mount(<V />, false);
    const row = closed.root.findAll((n) => n.props?.title === 'Last start' && 'summary' in n.props)[0];
    // E46 P1a (spec A.8.2 "Last start"): the summary LEADS with the verdict word, then the date; still no dip. Its colour
    // is the verdict's text shade (spec A.4.2: coloured text uses the *Text token of the same verdict).
    expect(row.props.summary).toMatch(/^Partly recorded( · |$)/);
    expect(row.props.summary).not.toContain('11.38');
    expect(row.props.summary).not.toContain('dipped to');
    expect(row.props.summaryColor).toBe(lightTheme.watchText);

    const r = await mount(<V />);
    const text = flat(r);
    expect(text).toContain('Partly recorded');
    expect(text).toContain(PARTLY_RECORDED_TEXT);
    expect(text).not.toMatch(/[Dd]ipped to 11\.38/);
    expect(text).toMatch(/Dipped to — V partly recorded/);
    expect(text).toMatch(/Peak draw — A partly recorded/);
    expect(text).toMatch(/Resistance — mΩ partly recorded/);
    expect(text).not.toContain('Normal');
    // The pill itself, in the last start's card (the summary and the sentence say the same words).
    const { CrankCard } = require('../src/app/vehicle/[id]');
    const card = r.root.findByType(CrankCard);
    expect(pillsIn(card, 'Partly recorded')).toEqual([lightTheme.watch]);
    // Its length is what the monitor recorded, not the start's (the crank screen's "Total recorded").
    expect(textIn(card)).toMatch(/588 ms recorded/);
    expect(textIn(card)).not.toMatch(/ms crank/);
  });

  it('control: a complete last start has no "Partly recorded" pill and reads as the crank\'s own length', async () => {
    const dev = 'partrec00008';
    const v = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [START_12(NOW - 9 * H)]);
    only(v.summary);
    setParams({ id: v.vid });
    const V = require('../src/app/vehicle/[id]').default;
    const r = await mount(<V />);
    const { CrankCard } = require('../src/app/vehicle/[id]');
    const card = r.root.findByType(CrankCard);
    expect(pillsIn(card, 'Partly recorded')).toEqual([]);
    expect(textIn(card)).toMatch(/1139 ms crank/);
    expect(textIn(card)).not.toMatch(/ms recorded/);
  });
});

describe('the crank screen', () => {
  const statOf = (r: ReactTestRenderer, label: string) => {
    const hits = r.root.findAll((n) => n.props && n.props.label === label && 'value' in n.props);
    expect(hits.length).toBeGreaterThan(0);
    return hits[0].props;
  };

  /** The crank's header card: its date, its sentence and its pills. */
  const headerCard = (r: ReactTestRenderer) => r.root.findAllByType(Card)[0];

  it('#13: the pill and the sentence; every figure marked as not the start\'s; no R, no CCA, no weak/normal', async () => {
    const dev = 'partrec00002';
    await withBothStarts(dev, NOW - 6 * H);
    // Its trace, so the sustained / held-above dashes below are the guard's and not just "no waveform".
    await DB.saveWaveform(dev, 13, TAIL_13());
    setParams({ id: `${dev}:13` });
    const C = require('../src/app/crank/[id]').default;
    const r = await mount(<C />);
    const text = flat(r);
    expect(text).toContain('Partly recorded');
    expect(text).toContain(PARTLY_RECORDED_TEXT);
    // The pill itself, in the header card (the sentence also starts "Partly recorded").
    expect(pillsIn(headerCard(r), 'Partly recorded')).toEqual([lightTheme.watch]);
    expect(pillsIn(headerCard(r), 'No start')).toEqual([]);
    expect(text).not.toContain('The waveform has not been downloaded yet');
    // The recorded figures stay, each marked: never read as the start's rest, dip or draw.
    // E46 A.4.2 (P2): a figure's colour is coloured text, so the amber is watchText (light watch is 2.49:1 on surface).
    for (const label of ['Rest, before', 'Lowest', 'Sag', 'Peak draw', 'At the dip']) {
      const s = statOf(r, label);
      expect([label, s.hint, s.color]).toEqual([label, 'not this start\'s - partly recorded', lightTheme.watchText]);
    }
    expect(statOf(r, 'Lowest').value).toBe('11.380');
    expect(text).toMatch(/Lowest 11\.380 V not this start's - partly recorded/);
    // Nothing judged on the tail it holds (12.16 V, 12.10 at worst): no sustained voltage, no weak/normal verdict.
    expect([statOf(r, 'Sustained').value, statOf(r, 'Sustained').hint]).toEqual(['—', 'partly recorded']);
    expect([statOf(r, 'Held above').value, statOf(r, 'Held above').hint]).toEqual(['—', 'partly recorded']);
    expect(text).not.toContain('Normal');
    expect(text).not.toContain('Weak');
    // No resistance from it, and the reason - not the rest-uncertain caveat about a soft resistance.
    expect(text).not.toContain('R = ΔV / ΔI');
    expect(text).toContain('Not applicable here: the monitor missed part of this event');
    expect(text).not.toContain('Implied cranking ability');
    expect(text).not.toContain('therefore the resistance — is softer than usual');
    expect(text).toContain('Not a health measurement: The monitor missed part of this event');
    // Its timings are what it recorded, not the start's; the "lowest point before the trigger" story is not told.
    // RE-PINNED (E46 QA-D): the story's plain words; e46QaFixesD.test.tsx shows them on a whole record.
    expect(text).toContain('these are the times of what it did record');
    expect(text).not.toContain('before the monitor recognised the start');
    expect(r.root.findAll((n) => n.props?.testID === 'crank-before-trigger')).toHaveLength(0);
  });

  it('control, #13\'s numbers and trace at class 4: the sustained and held-above values do appear', async () => {
    const dev = 'partrec00009';
    const v = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null },
      [{ ...PARTIAL_13(NOW - 10 * H), flags: (0xd44e & ~0xf000) | (4 << 12) }]);
    await DB.saveWaveform(dev, 13, TAIL_13());
    only(v.summary);
    setParams({ id: `${dev}:13` });
    const C = require('../src/app/crank/[id]').default;
    const r = await mount(<C />);
    expect(flat(r)).not.toContain('Partly recorded');
    expect([statOf(r, 'Sustained').value, statOf(r, 'Sustained').hint]).toEqual(['12.16', 'mean while cranking']);
    expect([statOf(r, 'Held above').value, statOf(r, 'Held above').hint]).toEqual(['12.10', 'worst compression']);
    expect(pillsIn(headerCard(r), 'Normal')).toEqual([lightTheme.good]);
    expect(pillsIn(headerCard(r), 'Partly recorded')).toEqual([]);
  });

  it('a partly recorded NO_START keeps its red "No start" pill beside "Partly recorded"', async () => {
    const dev = 'partrec00010';
    const v = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null },
      [{ ...PARTIAL_13(NOW - 11 * H), flags: 0xd44e | CFlag.NO_START, tCatchMs: null }]);
    only(v.summary);
    setParams({ id: `${dev}:13` });
    const C = require('../src/app/crank/[id]').default;
    const r = await mount(<C />);
    expect(pillsIn(headerCard(r), 'Partly recorded')).toEqual([lightTheme.watch]);
    expect(pillsIn(headerCard(r), 'No start')).toEqual([lightTheme.bad]);
    expect(flat(r)).toContain(PARTLY_RECORDED_TEXT);
  });

  it('control, #12: an ordinary start keeps its figures and its resistance', async () => {
    const dev = 'partrec00003';
    await withBothStarts(dev, NOW - 7 * H);
    setParams({ id: `${dev}:12` });
    const C = require('../src/app/crank/[id]').default;
    const r = await mount(<C />);
    const text = flat(r);
    expect(text).not.toContain('Partly recorded');
    expect(text).toMatch(/R = ΔV \/ ΔI = 4\.538 V ÷ 877 A = 5\.17 ± 0\.26 mΩ/);
    expect(statOf(r, 'Lowest').hint).toBeUndefined();
  });
});

describe('the history list', () => {
  it('#13 stays listed, "Partly recorded", with no dip, draw or resistance; #12 keeps its row', async () => {
    const { vid } = await withBothStarts('partrec00004', NOW - 8 * H);
    setParams({ id: vid });
    const Hs = require('../src/app/history/[id]').default;
    const r = await mount(<Hs />);
    const text = flat(r);
    expect(text).toContain('2 recorded starts');
    expect(pillsIn(r.root, 'Partly recorded')).toEqual([lightTheme.watch]);
    expect(text).toContain('Partly recorded - the monitor missed part of this event, so its dip and current are not this start\'s');
    expect(text).not.toContain('dipped to 11.38');
    expect(text).not.toContain('146 A');
    expect(text).toContain('dipped to 8.16 V · 877 A');
  });
});

describe('the trips tab and a drive', () => {
  it('starts with no drive: #13 is a start, "Partly recorded", not a full measurement, and no 11.38 V dip', async () => {
    await withBothStarts('partrec00005', NOW - 30 * H);
    const T = require('../src/app/(tabs)/trips').default;
    const r = await mount(<T />);
    const text = flat(r);
    expect(text).toContain('2 starts with no drive');
    expect(pillsIn(r.root, 'Partly recorded')).toEqual([lightTheme.watch]);
    expect(text).toContain('Partly recorded');
    expect(text).toContain('not a full crank measurement - partly recorded');
    expect(text).not.toContain('11.38 V dip');
    expect(text).toContain('8.16 V dip');
    expect(text).not.toContain('They are full crank measurements either way.');
  });

  /** A drive in the board's log from t0: `mins` charging, then an hour parked. */
  async function seedDrive(dev: string, t0: number, mins: number) {
    const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
    for (let s = 0; s <= mins * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 18, tempC: 29, soc: null });
    for (let s = 60; s <= 60 * 60; s += 60) rows.push({ epochS: t0 + mins * 60 + s, volts: 12.62, amps: -0.05, tempC: 29, soc: null });
    await DB.insertSamples(dev, rows as any);
  }

  it('a drive\'s starts: #13 is listed "Partly recorded" with no dip or draw; the drive was started by #12', async () => {
    const dev = 'partrec00006';
    const t0 = NOW - 3 * 86400;
    await withBothStarts(dev, t0 - 10);
    await seedDrive(dev, t0, 20);
    setParams({ id: `${dev}:${t0}` });
    const D = require('../src/app/trip/[id]').default;
    const r = await mount(<D />);
    const text = flat(r);
    expect(text).toContain('2 starts');
    expect(text).toContain('Partly recorded');
    expect(pillsIn(r.root, 'Partly recorded')).toEqual([lightTheme.watch]);
    expect(text).toContain(PARTLY_RECORDED_TEXT);
    expect(text).toContain('dip — — A');
    // Its length is what the monitor recorded, not the start's; #12's is its own.
    expect(text).toContain('dip — — A 588 ms recorded');
    expect(text).toMatch(/877 A 1139 ms (?!recorded)/);
    expect(text).not.toContain('dip 11.38 V');
    expect(text).not.toContain('-146 A');
    expect(text).toContain('dip 8.16 V');
    expect(text).toMatch(/dipped to 8\.16 V/);
  });

  it('with the keys they are really stored under (re-keyed, negative): the drive was started by the 15:50:45 start, listed first', async () => {
    // Stored re-keyed (crankKey.ts), as on 1c8f5733cfae: the complete start -1794347445000012, the partial record
    // 2 s later -1794347447000013. Ascending keys put the partial record first, and the Started card named it.
    const dev = 'partrec00011';
    const t0 = NOW - 5 * 86400;
    const at = t0 - 10;
    const v = await addVehicle(dev);
    const k12 = rekeyedSeq(at, 12)!;
    const k13 = rekeyedSeq(at + 2, 13)!;
    expect(k13).toBeLessThan(k12);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [START_12(at, k12), PARTIAL_13(at + 2, k13)]);
    expect((await DB.listCranks(dev, 10, null)).map((c) => c.seq).sort()).toEqual([k12, k13].sort());
    only(v.summary);
    await seedDrive(dev, t0, 20);
    setParams({ id: `${dev}:${t0}` });
    const D = require('../src/app/trip/[id]').default;
    const r = await mount(<D />);
    const text = flat(r);
    expect(text).toContain('2 starts');
    // The Started card names the complete start and its dip, not the partial record.
    expect(text).toMatch(/dipped to 8\.16 V/);
    expect(text).not.toMatch(/partly recorded - no dip measured/);
    // The start rows in the order the drive happened: the complete start, then the partial record.
    // The host views the rows render to, each carrying its accessibility label, in tree order.
    const rows = r.root.findAll((n) => typeof n.type === 'string'
      && typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith('Start '))
      .map((n) => n.props.accessibilityLabel as string);
    expect(rows).toEqual([expect.stringMatching(/, dipped to 8\.16 volts$/), expect.stringMatching(/, partly recorded$/)]);
  });

  it('a drive whose only start is partly recorded does not give it a dip', async () => {
    const dev = 'partrec00007';
    const t0 = NOW - 4 * 86400;
    const v = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [PARTIAL_13(t0 - 8)]);
    only(v.summary);
    await seedDrive(dev, t0, 20);
    setParams({ id: `${dev}:${t0}` });
    const D = require('../src/app/trip/[id]').default;
    const text = flat(await mount(<D />));
    expect(text).toMatch(/partly recorded - no dip measured/);
    expect(text).not.toMatch(/dipped to 11\.38/);
  });
});
