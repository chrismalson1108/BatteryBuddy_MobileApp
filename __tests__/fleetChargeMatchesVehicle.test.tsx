/**
 * OPEN_WORK E35 (Chris, 2026-11-11, JS build 75): My Vehicles and the vehicle screen show the same state of charge.
 *
 * What he saw at 09:00 CST (15:00Z): Luke v2.2 (2016 Camry, board 1c8f5733cfae) on My Vehicles read "—", "no reading
 * yet", "Updated 13h ago"; the car's own screen at the same moment read 100 %, "last rest, 21 h ago · has been driven
 * since", "Well charged". "It should always show the state of charge, even if it's quite a bit ago."
 *
 * Reproduced on the production rows (fixtures/fleetChargeLuke_2026-11-11.json, read-only bb-read), two causes:
 *  1. The card's rest came from fleetCharge's log of the 26 h before NOW. The phone's newest row was 01:05Z, so at
 *     15:00Z that log began 12 h into the 17.4 h rest of 11-10 (01:03-18:25Z): the card took it as 5.4 h old, its
 *     settling bound withheld the figure, and the card fell through to "not measured". The vehicle screen reads the day
 *     before the newest stored sample, back to the drive before it, and saw the whole rest.
 *  2. The 17 INTERLEAVED rows retracted in the cloud at 01:41Z (two lie over that rest) arrived in a pull that brought
 *     nothing else, and such a pull never refreshed the fleet: the summary kept 01:30Z's "withheld" until Home's focus
 *     refresh rebuilt it - with the 26 h log.
 * Now both screens read one summary through one function (domain/shownCharge.ts chargeFigureArgs), the summary's rest
 * is built by the vehicle screen's own loader (state/restInputs.ts), and a pull that changes annotations, temperature
 * references or calibration snapshots refreshes the fleet (sync.ts pulled.quality).
 *
 * The real store, src/db, sync.ts and both screens; the cloud is a FakeSupabase. Board epochs throughout.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { ReactTestRenderer, ReactTestInstance } from 'react-test-renderer';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeSupabase } from '../test-utils/fakeSupabase';

// Required after loadStore (its resetModules): the screens must share this React.
let React: typeof import('react');
let TestRenderer: typeof import('react-test-renderer');
let act: typeof import('react-test-renderer').act;

jest.setTimeout(300_000);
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
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  getBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
}));
jest.mock('react-native-maps', () => {
  const R = require('react');
  const C = ({ children }: any) => R.createElement('Map', null, children);
  return { __esModule: true, default: C, Polyline: () => null, Marker: () => null, PROVIDER_DEFAULT: null };
});
jest.mock('expo-camera', () => ({}));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

/* ------------------------------------------------------------------ the two screens, read the same way */

async function settle(n: number) {
  for (let i = 0; i < n; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise<void>((r) => setImmediate(r)); });
  }
}
/** The text a person reads under an instance. */
function textOf(n: ReactTestInstance | string): string {
  return typeof n === 'string' ? n : n.children.map(textOf).join('');
}
/** Every string in a rendered tree, joined. */
function treeText(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(treeText).join(' ');
  return treeText(node.children ?? null);
}

/** What a screen shows for State of charge: the figure, its colour, the bar or arc, and the line under it. */
interface ShownSoc { text: string; color: string; fraction: number | null; hint: string | null }

async function mount(el: React.ReactElement, ready: (r: ReactTestRenderer) => boolean): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(el); });
  for (let i = 0; i < 600 && !ready(tree); i++) await settle(1);
  await settle(30);
  return tree;
}

/** The vehicle screen's charge gauge (testID gauge-charge) and the caption under it. */
async function vehicleSoc(vehicleId: string): Promise<ShownSoc> {
  require('expo-router').__params.current = { id: vehicleId };
  const V = require('../src/app/vehicle/[id]').default;
  // Loaded: the closed view down to the last start (the gauge itself reads the fleet summary from the first render).
  const loaded = (r: ReactTestRenderer) => /Last start/.test(treeText(r.toJSON()))
    && r.root.findAll((n) => n.props?.testID === 'gauge-charge').length > 0;
  const tree = await mount(React.createElement(V), loaded);
  const gauge = tree.root.findAll((n) => n.props?.testID === 'gauge-charge' && typeof n.type !== 'string')[0];
  const after = (gauge.parent as ReactTestInstance).children.slice((gauge.parent as ReactTestInstance).children.indexOf(gauge) + 1);
  const hintNode = after.find((c) => typeof c !== 'string' && c.props?.testID !== 'gauge-charge-words') as ReactTestInstance | undefined;
  const out = { text: gauge.props.label, color: gauge.props.color, fraction: gauge.props.value ?? null, hint: hintNode ? textOf(hintNode) : null };
  await act(async () => { tree.unmount(); });
  return out;
}

/** My Vehicles' card for `name`: its State of charge figure (FleetFigure's props). */
async function listSoc(name: string): Promise<ShownSoc> {
  require('expo-router').__params.current = {};
  const F = require('../src/app/(tabs)/index').default;
  const figures = (r: ReactTestRenderer) => r.root.findAll((n) => n.props?.title === 'State of charge' && 'hint' in n.props);
  const tree = await mount(React.createElement(F), (r) => figures(r).length > 0);
  const cards = tree.root.findAll((n) => n.props?.summary?.vehicle?.name === name && typeof n.type !== 'string');
  expect(cards.length).toBeGreaterThan(0);
  const fig = cards[0].findAll((n) => n.props?.title === 'State of charge' && 'hint' in n.props)[0];
  const out = { text: fig.props.text, color: fig.props.color, fraction: fig.props.fraction ?? null, hint: fig.props.hint ?? null };
  await act(async () => { tree.unmount(); });
  return out;
}

/** The text under an instance, words spaced, whitespace collapsed. */
function spaced(n: ReactTestInstance | string): string {
  return (typeof n === 'string' ? n : n.children.map(spaced).join(' ')).replace(/\s+/g, ' ').trim();
}

/** Open a screen's Details (its DetailsToggle) and return what its State of charge part says. */
async function openChargeDetails(tree: ReactTestRenderer, toggleId: string, detailsId: string): Promise<string> {
  const toggle = tree.root.findAll((n) => n.props?.testID === toggleId && typeof n.props.onPress === 'function')[0];
  await act(async () => { toggle.props.onPress(); });
  await settle(5);
  const details = tree.root.findAll((n) => n.props?.testID === detailsId)[0];
  return spaced(details).split('State of health')[0].trim();
}

/** E40: the vehicle screen's charge Details, opened as a person opens them. */
async function vehicleChargeDetails(vehicleId: string): Promise<string> {
  require('expo-router').__params.current = { id: vehicleId };
  const V = require('../src/app/vehicle/[id]').default;
  const loaded = (r: ReactTestRenderer) => /Last start/.test(treeText(r.toJSON()))
    && r.root.findAll((n) => n.props?.testID === 'vehicle-gauge-details-toggle').length > 0;
  const tree = await mount(React.createElement(V), loaded);
  const out = await openChargeDetails(tree, 'vehicle-gauge-details-toggle', 'vehicle-gauge-details');
  await act(async () => { tree.unmount(); });
  return out;
}

/** E40: My Vehicles' card Details for `name`, opened as a person opens them. */
async function listChargeDetails(name: string): Promise<string> {
  require('expo-router').__params.current = {};
  const F = require('../src/app/(tabs)/index').default;
  const tree = await mount(React.createElement(F), (r) => r.root.findAll((n) => n.props?.summary?.vehicle?.name === name).length > 0);
  const card = tree.root.findAll((n) => n.props?.summary?.vehicle?.name === name && typeof n.type !== 'string')[0];
  const toggle = card.findAll((n) => n.props?.testID === 'fleet-card-details-toggle' && typeof n.props.onPress === 'function')[0];
  await act(async () => { toggle.props.onPress(); });
  await settle(5);
  const details = card.findAll((n) => n.props?.testID === 'fleet-card-details')[0];
  const out = spaced(details).split('State of health')[0].trim();
  await act(async () => { tree.unmount(); });
  return out;
}

function loadScreens(h: StoreHarness) {
  void h;
  React = require('react');
  TestRenderer = require('react-test-renderer');
  act = TestRenderer.act;
}

/* ------------------------------------------------------------------ Luke v2.2 on its real rows */

const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'fleetChargeLuke_2026-11-11.json'), 'utf8'));
const DEV = '1c8f5733cfae';
const OWNER = 'owner-luke';
/** 2026-11-11 01:30Z: after Luke's phone's last upload (01:05Z), before the retraction. */
const T0 = 1794360600;
/** 2026-11-11 15:00Z: Chris's report, 09:00 CST. */
const T1 = 1794409200;
/** The retraction: retracted_at, and the server's changed_at stamp. */
const RETRACTED_AT = 1794361291;
const RETRACTED_CHANGED_AT = '2026-11-11T01:41:31.170061+00:00';
/**
 * The rest the vehicle screen quoted: the reading at 18:25:39Z on 11-10. The rest began at 01:03:34Z, but the screen's
 * log starts a day before the newest stored row (01:05:15Z on 11-11), and a log holding a later drive reaches back no
 * further (vehicleView.rowsBackToLastDrive), so the screen counts it from 01:05:15Z: rested 62,421 s, 101 s short of the
 * whole log's 62,522 (a slightly wider settling term, the conservative side). The card now counts it the same way.
 */
const REST_AT = 1794335139;
const REST_RESTED_S = 62421;

/**
 * The cloud as it stood at 01:30Z: the 17 rows not yet retracted, nothing changed after 01:41Z. Returns the changes
 * to make at 01:41Z. guard_annotation_update (20261021000000) is emulated on the annotation upsert: a stale or
 * foreign-source copy never rolls a row back and a retraction is never cleared - without it the phone's push-back of
 * the copies it pulled would undo the retraction in this fake (it has no triggers), as it cannot in the real one.
 */
function lukeCloud(nowMs: () => number): { cloud: FakeSupabase; retract: () => number } {
  const cloud = new FakeSupabase({ userId: OWNER, clock: nowMs, primaryKeys: { devices: 'device_id' } });
  const own = (r: Record<string, any>) => ({ owner_id: OWNER, ...r });
  cloud.seed('vehicles', [own({ ...FX.vehicle, deleted_at: null, archived_at: null, merged_into: null })]);
  cloud.seed('batteries', [own(FX.battery)]);
  cloud.seed('devices', [own(FX.device)]);
  cloud.seed('samples', FX.samples.map(([epoch_s, volts, amps, temp_c, soc]: number[]) => own({ device_id: DEV, epoch_s, volts, amps, temp_c, soc })));
  for (const t of ['estimator_state', 'ocv_readings', 'crank_events', 'device_calibration']) cloud.seed(t, FX[t].map(own));
  const all = FX.data_annotations.map(own);
  const retracted = all.filter((a: any) => a.retracted_at === RETRACTED_AT);
  const later = all.filter((a: any) => a.retracted_at !== RETRACTED_AT && Date.parse(a.changed_at) > Date.parse(RETRACTED_CHANGED_AT));
  cloud.seed('data_annotations', all.filter((a: any) => !later.includes(a)).map((a: any) => (retracted.includes(a)
    ? { ...a, retracted_at: null, updated_at: a.created_at, changed_at: new Date(a.created_at * 1000).toISOString() } : a)));
  const from = cloud.from.bind(cloud);
  (cloud as any).from = (table: string) => {
    const q: any = from(table);
    if (table !== 'data_annotations') return q;
    const upsert = q.upsert.bind(q);
    q.upsert = (rows: any, opts: any) => upsert((Array.isArray(rows) ? rows : [rows]).filter((r: any) => {
      const cur = cloud.tableRows(table).find((x) => x.id === r.id);
      return !cur || (cur.source === r.source && cur.retracted_at == null && Number(r.updated_at) > Number(cur.updated_at));
    }), opts);
    return q;
  };
  const retract = () => {
    const rows = cloud.tableRows('data_annotations');
    for (const a of retracted) Object.assign(rows.find((x) => x.id === a.id)!, { retracted_at: RETRACTED_AT, updated_at: a.updated_at, changed_at: RETRACTED_CHANGED_AT });
    for (const a of later) rows.push({ synced_at: a.changed_at, ...a });
    return retracted.length;
  };
  return { cloud, retract };
}

describe('Luke v2.2 on its real rows, 2026-11-11 (in-sample regression pin)', () => {
  let h: StoreHarness | null = null;
  afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

  test('an annotation-only pull retracts the INTERLEAVED rows over the last rest: the fleet refreshes, and My Vehicles shows the vehicle screen\'s figure, tier, colour and age', async () => {
    let nowMs = T0 * 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const { cloud, retract } = lukeCloud(() => nowMs);
    h = loadStore({ cloud, realSync: true, online: true });
    loadScreens(h);
    const luke = () => h!.useApp.getState().fleet.find((f) => f.device?.device_id === DEV)!;

    // 01:30Z: the phone pulls Luke's rows. The rest is under live INTERLEAVED rows: both screens withhold ITS figure.
    await h.useApp.getState().pushToCloud();
    expect(luke().lastRest).toMatchObject({ epochS: REST_AT, drivenSince: true });
    expect(luke().lastRest!.excluded).toBe('inside a data-quality window that excludes resting voltage (interleaved log streams)');
    // RE-PINNED (OPEN_WORK E40, Chris 2026-11-11: "It should always be showing the latest SOC"). Before E40 both screens
    // read { text: '—', hint: 'withheld' } here. A newest rest with no number now gives way to the newest older rest that
    // has one, with its own age: the board's 65-minute reading of 11-06 22:17:43Z (12.593 V), driven since. Its range is
    // wider than the Rough bar, so it is shown with that range beside it (E12's rule), its tier still Withheld. The two
    // screens still agree, which is what this test pins.
    expect(luke().lastRest!.prior).toMatchObject({ epochS: 1794003463, restedS: 3900, drivenSince: true, tempValid: true });
    const figA = require('../src/domain/shownCharge').shownChargeFigure(luke(), T0);
    expect(figA).toMatchObject({ kind: 'none', pct: null, label: 'last rest, 4 days ago · has been driven since' });
    expect(figA.q.tier).toBe('withheld');
    expect(figA.newerRest).toBe('A newer rest, 7 h ago, gives no number: it is inside a data-quality window that excludes resting voltage (interleaved log streams).');
    const vehicleA = await vehicleSoc(luke().vehicle.id);
    // E52 (2026-12-05): NOT settling-corrected. That rest is the board's 65-minute reading (restedS 3900): an estimate of
    // the 12-hour voltage already, with no engine stop seen by the log to count a correction from
    // (shownCharge.sinceEarliestStopOf), so it reads as before E52.
    expect(luke().lastRest!.prior!.sinceEarliestStopS).toBeUndefined();
    // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09, of "40–100% · last rest, 2 days ago": "I said get rid of these"): the
    // hint was '30–100% · last rest, …'. The range is no longer beside the number; it is under "How sure is this?".
    expect(vehicleA).toMatchObject({ text: '90%', hint: 'last rest, 4 days ago · has been driven since' });
    expect(figA.detail).not.toMatch(/mV/);
    expect(await listSoc('Luke v2.2')).toEqual(vehicleA);

    // 01:41Z the cloud retracts 17 rows; 15:00Z the phone syncs. Luke's phone has uploaded nothing since 01:05Z, so
    // this pull brings annotations and nothing else.
    expect(retract()).toBeGreaterThanOrEqual(2);
    nowMs = T1 * 1000;
    const fleetBefore = h.useApp.getState().fleet;
    await h.useApp.getState().pushToCloud();
    const r = await h.fakes.syncToCloud.mock.results.at(-1)!.value;
    // What the pull left, before any screen mounts (Home refreshes a fleet over a minute old when it is focused).
    const refreshedByPull = h.useApp.getState().fleet !== fleetBefore;
    const restAfterPull = luke().lastRest;

    // The vehicle screen first: it never refreshes the fleet, so My Vehicles' card cannot be rebuilt in between.
    const vehicle = await vehicleSoc(luke().vehicle.id);
    const list = await listSoc('Luke v2.2');
    expect(h.useApp.getState().activeDeviceId).toBeNull();   // not live (this phone never paired Luke's board)
    // What Chris saw: "—, no reading yet" on the card beside "100 %, last rest, 21 h ago" on the vehicle screen.
    expect(list).toEqual(vehicle);
    expect(vehicle.text).toBe('100%');
    expect(vehicle.hint).toBe('last rest, 21 h ago · has been driven since');

    // The annotation-only pull refreshed the fleet itself, and the summary's rest is the vehicle screen's.
    expect(r.pulled).toMatchObject({ vehicles: 0, cranks: 0, waveforms: 0, ocv: 0, readings: 0 });
    expect(r.pulled.quality).toBeGreaterThan(0);
    expect(refreshedByPull).toBe(true);
    expect(restAfterPull).toMatchObject({ epochS: REST_AT, restedS: REST_RESTED_S, drivenSince: true, tempValid: true });
    expect(restAfterPull!.excluded ?? null).toBeNull();
  });
});

/* ------------------------------------------------------------------ E40: the Corolla and Luke's newest rests, real rows */

/**
 * A cloud holding a board's real rows as they stood at T (fixtures from the read-only bb-read pull of 2026-11-11
 * ~23:57Z): every row the board had stamped by T, and every annotation written by T. `unretract`: that one annotation as
 * it stood before its retraction.
 */
function realCloudAt(fxName: string, T: number, unretract: string | null = null): { cloud: FakeSupabase; dev: string; fx: any } {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', fxName), 'utf8'));
  const dev = fx.device.device_id as string;
  const owner = 'owner-e40';
  const cloud = new FakeSupabase({ userId: owner, clock: () => T * 1000, primaryKeys: { devices: 'device_id' } });
  const own = (r: Record<string, any>) => ({ owner_id: owner, ...r });
  cloud.seed('vehicles', [own({ ...fx.vehicle, deleted_at: null, archived_at: null, merged_into: null })]);
  cloud.seed('batteries', [own(fx.battery)]);
  cloud.seed('devices', [own(fx.device)]);
  cloud.seed('samples', fx.samples.filter((x: number[]) => x[0] <= T)
    .map(([epoch_s, volts, amps, temp_c, soc]: number[]) => own({ device_id: dev, epoch_s, volts, amps, temp_c, soc })));
  cloud.seed('estimator_state', fx.estimator_state.filter((r: any) => r.read_at <= T).map(own));
  cloud.seed('ocv_readings', fx.ocv_readings.filter((r: any) => r.epoch_s <= T).map(own));
  cloud.seed('crank_events', fx.crank_events.filter((r: any) => r.epoch_s <= T).map(own));
  cloud.seed('device_calibration', fx.device_calibration.filter((r: any) => r.calibrated_at <= T).map(own));
  cloud.seed('data_annotations', fx.data_annotations.filter((a: any) => a.created_at <= T).map((a: any) => own(a.id === unretract
    ? { ...a, retracted_at: null, updated_at: a.created_at, changed_at: new Date(a.created_at * 1000).toISOString() } : a)));
  return { cloud, dev, fx };
}

describe('OPEN_WORK E40 on the real rows (in-sample regression pins)', () => {
  let h: StoreHarness | null = null;
  afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

  /**
   * Chris, 2026-11-11 17:47 CST (23:47Z), JS 76: "Why is it being withheld now? It should always be showing the latest
   * SOC." The Silverback Corolla (board 1c8f5733ce4a) read "—", "withheld" on its gauge; Details "estimate, reads high ·
   * 5h after engine off ... Estimated from 12.55 V while parked ... No number: the range is wider than the Rough bar".
   * The car was driven at 18:58-19:02Z after a 17 h rest; the newest reading is 23:45:42Z, 12.550 V, 0 A, 35.81 C. 4.7 h
   * after the stop the settling bound makes the range wider than the Rough bar: withheld under E12's charge rule, which
   * E40 reverses. The number is shown with its range beside it; its tier stays Withheld, and Details says so.
   *
   * ⚠️ RE-PINNED BY E52 (Chris, 2026-12-05: "pick the resting voltage prediction method with the best error and have the
   * soc guess utilize that"). The number is now the reading less the typical settling still to come 4.7 h after the stop
   * (65 mV): 12.485 V, 63.9 %, where E40 showed 70 %. The correction moves the number and the low edge, never the label
   * (socCharge.voltsFigureApplied): the tier stays Withheld with E40's reason, the top of the range stays 85 %, and the
   * low edge is 5 points lower, 30 %. So both screens show 65 % (the Rough grid) with 30-85 % beside it, and Details
   * says Withheld.
   */
  test('the Silverback Corolla at 23:47Z: its parked reading past the Rough bar shows its corrected number (E52) with its range, the same on both screens, Withheld in Details', async () => {
    const T = 1794440820;   // 2026-11-11 23:47:00Z
    jest.spyOn(Date, 'now').mockImplementation(() => T * 1000);
    const { cloud, dev } = realCloudAt('fleetChargeCorolla_2026-11-11.json', T);
    h = loadStore({ cloud, realSync: true, online: true });
    loadScreens(h);
    await h.useApp.getState().pushToCloud();
    const f = h.useApp.getState().fleet.find((x) => x.device?.device_id === dev)!;
    // The state Chris saw: the newest reading parked, 4.7 h after the engine stopped, and nothing in a data-quality window.
    expect(f.lastSample).toMatchObject({ epoch_s: 1794440742, volts: 12.55, amps: 0 });
    expect(f.chargeInputs?.stop?.stopS).toBe(1794423796);
    const fig = require('../src/domain/shownCharge').shownChargeFigure(f, T);
    expect(fig).toMatchObject({ kind: 'none', pct: null, label: 'estimate, corrected for settling · 5h after engine off' });
    expect(fig.q).toMatchObject({ quantity: 'charge_pct', tier: 'withheld', value: null, reason: 'the range is wider than the Rough bar' });
    expect(fig.detail).toContain('Estimated from 12.55 V while parked, less 65 mV');

    const vehicle = await vehicleSoc(f.vehicle.id);
    const list = await listSoc('Silverback Corolla');
    expect(h.useApp.getState().activeDeviceId).toBeNull();
    expect(list).toEqual(vehicle);
    // Before E40 both read { text: '—', hint: 'withheld' }; under E40 before E52, { text: '70%', hint: '35–85% · estimate,
    // reads high · 5h after engine off' }.
    // A number past the Rough bar prints on the Rough 5-point grid (E40): 63.9 % reads 65 %.
    // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09: "I said get rid of these"): the hint was '30–85% · estimate, …'. The
    // range is in Details on both screens now (below).
    expect(vehicle).toMatchObject({ text: '65%', hint: 'estimate, corrected for settling · 5h after engine off' });
    expect(vehicle.fraction).toBeCloseTo(0.6387, 3);
    expect(fig.q.wideRangeFigure.value).toBeCloseTo(63.87, 1);
    // The top edge is the uncorrected figure's (80.3 %, printed as 85 % on the Rough grid).
    expect(fig.q.wideRangeFigure.hi).toBeCloseTo(80.28, 1);
    // E24: coloured by the printed number, as the health figure past the Rough bar is.
    const { lightTheme, chargeColor } = require('../src/ui/theme');
    expect(vehicle.color).toBe(chargeColor(lightTheme, 0.65));

    // Details: the tier stays Withheld with its reason, on both screens; the vehicle screen keeps what would lift it.
    const vd = await vehicleChargeDetails(f.vehicle.id);
    expect(vd).toContain('Withheld');
    expect(vd).toContain('Range 30–85%');
    expect(vd).toContain('estimate, corrected for settling · 5h after engine off');
    expect(vd).toContain('Treat it as Rough or worse: the range is wider than the Rough bar.'); // E59 re-pin (tierText)
    expect(vd).not.toContain('Shown only with its range');
    expect(vd).not.toContain('No number');
    expect(vd).toMatch(/To improve: Wait until 12 h after the engine stopped\./);
    const ld = await listChargeDetails('Silverback Corolla');
    expect(ld).toContain('Withheld · the range is wider than the Rough bar');
    expect(ld).toContain('Range 30–85%');
    expect(ld).toContain('estimate, corrected for settling · 5h after engine off');
  });

  /**
   * Luke v2.2 (board 1c8f5733cfae), the INTERLEAVED annotation written at 19:49Z by a phone on detectInterleave v3 over
   * 11-11 17:51:50-17:52:27Z, at the start of the rest after the 17:48Z engine run, retracted at 23:48:53Z. Here it is
   * live, as before the retraction, at 20:00Z (the car driving again since 19:45Z).
   *
   * ⚠️ DIAGNOSED FROM THESE ROWS: THE WINDOW NEVER EXCLUDED THE REST THE GAUGE QUOTES. That rest (17:50:07-19:45:38Z)
   * ended after 1 h 55 min, under the 4 h a direct reading needs, and the board's 65-minute curve on it was turned down,
   * so it never settled: chargeFigure's last-rest tier quotes the newest SETTLED rest (R2), the 14.1 h one read at
   * 15:11:17Z, with or without the annotation. So this state reads the same before E40; it pins that both screens quote
   * the older usable rest with its age while the window is live. The DQ-excluded newest rest E40 changes is pinned on
   * the 11-10 INTERLEAVED rows (the E35 test above) and on synthetic rows below.
   */
  test('Luke v2.2 at 20:00Z with the 17:51Z INTERLEAVED window live: both screens quote the older usable rest with its age', async () => {
    const T = 1794427200;   // 2026-11-11 20:00:00Z
    const ANN = '1c8f5733cfae:INTERLEAVED:1794419510';
    jest.spyOn(Date, 'now').mockImplementation(() => T * 1000);
    const { cloud, dev } = realCloudAt('fleetChargeLukeDq_2026-11-11.json', T, ANN);
    h = loadStore({ cloud, realSync: true, online: true });
    loadScreens(h);
    await h.useApp.getState().pushToCloud();
    const live = (await h.DB.listAnnotations(dev)).find((a: any) => a.id === ANN);
    expect(live).toMatchObject({ kind: 'INTERLEAVED', from_s: 1794419510, to_s: 1794419547, retracted_at: null });
    const f = h.useApp.getState().fleet.find((x) => x.device?.device_id === dev)!;
    expect(f.lastRest).toMatchObject({ epochS: 1794409877, restedS: 50742, drivenSince: true, tempValid: true });
    expect(f.lastRest!.excluded ?? null).toBeNull();
    const vehicle = await vehicleSoc(f.vehicle.id);
    const list = await listSoc('Luke v2.2');
    expect(vehicle).toMatchObject({ text: '95%', hint: 'last rest, 5 h ago · has been driven since' });
    expect(list).toEqual(vehicle);
  });
});

/* ------------------------------------------------------------------ every state, on synthetic rows */

describe('My Vehicles and the vehicle screen show the same charge in every state (SYNTHETIC rows, the real store)', () => {
  const NOW = 1794409200;
  const H = 3600;
  const BOARD = '1c8f5733aa01';
  let h: StoreHarness | null = null;
  afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

  /**
   * A fresh app at NOW with one car: a flooded 50 Ah / 640 CCA battery and a board on it. No peripheral id, as on a
   * phone that has not paired this board itself: the vehicle screen's reconnect on arrival then has nothing to reach,
   * so neither screen is live (live, the vehicle screen lays its frame over the summary, by design).
   */
  async function car(name: string): Promise<{ h: StoreHarness; vid: string; bid: string }> {
    jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    h = loadStore();
    loadScreens(h);
    const vid = await h.DB.createVehicle({ name });
    const bid = await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640, installed_at: NOW - 400 * 86400 });
    await h.DB.upsertDevice({ device_id: BOARD, vehicle_id: vid, transport: 'ble', peripheral_id: null, last_seen_at: NOW - 60, firmware: '0.46.0' });
    return { h, vid, bid };
  }
  /** A temperature that is a measurement: it moves through the day (a flat one would read as a frozen sensor). */
  const tempAt = (s: number) => +(20 + 2 * Math.sin((2 * Math.PI * s) / 86400) + ((s / 60) % 3) * 0.0625).toFixed(4);
  /** A 20-minute drive ending at `restS`, `hours` parked (relaxing towards 12.62 V), then a 20-minute drive. */
  async function restThenDrive(hh: StoreHarness, restS: number, hours: number) {
    const rows: { epochS: number; volts: number; amps: number; tempC: number; soc: null }[] = [];
    const drive = (fromS: number) => { for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: fromS + s, volts: 14.05, amps: 12, tempC: tempAt(fromS + s) + 10, soc: null }); };
    drive(restS - 20 * 60 - 10);
    for (let s = 0; s <= hours * H; s += s < 70 * 60 ? 10 : 60) {
      rows.push({ epochS: restS + s, volts: +(12.62 + 0.06 * Math.exp(-s / 1800)).toFixed(4), amps: -0.03, tempC: tempAt(restS + s), soc: null });
    }
    drive(restS + hours * H + 60);
    await hh.DB.insertSamples(BOARD, rows as any);
  }
  /** Refresh the fleet, then read both screens; also the figure's kind and label, so each case is the state it names. */
  async function both(hh: StoreHarness, vid: string, name: string) {
    await hh.useApp.getState().refreshFleet();
    const f = hh.useApp.getState().fleet.find((x) => x.vehicle.id === vid)!;
    const fig = require('../src/domain/shownCharge').shownChargeFigure(f, NOW);
    const vehicle = await vehicleSoc(vid);
    const list = await listSoc(name);
    expect(hh.useApp.getState().activeDeviceId).toBeNull();   // not live: both read the summary alone
    return { f, fig, vehicle, list };
  }

  test('a fresh count (the phone\'s, anchored ten minutes ago, the log quiet since)', async () => {
    const { h: hh, vid } = await car('Count car');
    const est = require('../src/domain/estimation');
    const soc = 0.83;
    const count = {
      ...est.emptyPhoneCount(), soc, anchored: true, anchorKind: 'rested12h', anchorEpochS: NOW - 600, anchorParkedS: 43200,
      anchorTempC: 25, anchorTempValid: true, anchorVoltsCalibrated: false, anchorVolts: require('../src/domain/chemistry').ocvFromSoc(soc, 0),
      anchorSoc: soc, sinceAnchorS: 600, countedS: 600, validS: 600, tempBins: { 25: 600 }, tMinC: 25, tMaxC: 25,
    };
    const rows = [];
    for (let s = NOW - 2 * H; s <= NOW - 30; s += 60) rows.push({ epochS: s, volts: 12.6, amps: -0.04, tempC: tempAt(s), soc: null });
    await hh.DB.insertSamples(BOARD, rows as any);
    await require('../src/state/socPersist').persistSocState(BOARD, { ...est.initialSocState(), soc, confidence: 0.9, anchored: true, secondsSinceAnchor: 600, count }, NOW - 120);
    const { fig, vehicle, list } = await both(hh, vid, 'Count car');
    expect([fig.kind, fig.source]).toEqual(['measured', 'phone']);
    expect(vehicle.text).toMatch(/^\d+%$/);
    expect(list).toEqual(vehicle);
  });

  test('a rest hours old, driven since', async () => {
    const { h: hh, vid } = await car('Hours car');
    await restThenDrive(hh, NOW - 21 * H, 16);
    const { fig, vehicle, list } = await both(hh, vid, 'Hours car');
    expect(fig.kind).toBe('last-rest');
    expect(vehicle.hint).toBe('last rest, 5 h ago · has been driven since');
    expect(vehicle.text).toMatch(/^\d+%$/);
    expect(list).toEqual(vehicle);
  });

  test('a rest days old: its age in days', async () => {
    const { h: hh, vid } = await car('Days car');
    await restThenDrive(hh, NOW - 5 * 86400 - 16 * H, 16);
    const { fig, vehicle, list } = await both(hh, vid, 'Days car');
    expect(fig.kind).toBe('last-rest');
    expect(vehicle.hint).toBe('last rest, 5 days ago · has been driven since');
    expect(vehicle.text).toMatch(/^\d+%$/);
    expect(list).toEqual(vehicle);
  });

  test('withheld: the same rest inside a ground test - never a figure on either screen', async () => {
    const { h: hh, vid } = await car('Withheld car');
    const restS = NOW - 5 * 86400 - 16 * H;
    await restThenDrive(hh, restS, 16);
    const { expectedAnnotationId } = require('../src/domain/dataQuality');
    const a = { device_id: BOARD, kind: 'GROUND_TEST', from_s: restS - H, source: 'owner', detector: null };
    await hh.DB.upsertAnnotation({
      ...a, id: expectedAnnotationId(a), to_s: restS + 17 * H, detector_version: null, params: null, note: 'matrix',
      retracted_at: null, created_at: NOW - 86400, updated_at: NOW - 86400,
    } as any);
    const { f, fig, vehicle, list } = await both(hh, vid, 'Withheld car');
    expect(f.lastRest?.excluded).toMatch(/ground test/);
    expect([fig.kind, fig.pct]).toEqual(['none', null]);
    expect(vehicle).toMatchObject({ text: '—', fraction: null, hint: 'No number yet' });
    // E46 A.9 row 12a: both screens word it from ui/statusWords, so the strict check is back: the same in every field.
    expect(list).toEqual(vehicle);
  });

  // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09: "I said get rid of these"): was "its number with its range beside it".
  test('E40/E59: a parked reading 5 h after the stop, past the Rough bar: its number and age, its range and Withheld in Details', async () => {
    const { h: hh, vid } = await car('Wide car');
    const stopS = NOW - 5 * H;
    const rows: { epochS: number; volts: number; amps: number; tempC: number; soc: null }[] = [];
    for (let s = stopS - 20 * 60; s < stopS; s += 10) rows.push({ epochS: s, volts: 14.05, amps: 12, tempC: tempAt(s) + 10, soc: null });
    for (let s = stopS; s <= NOW - 60; s += s - stopS < 70 * 60 ? 10 : 60) {
      rows.push({ epochS: s, volts: +(12.62 + 0.06 * Math.exp(-(s - stopS) / 1800)).toFixed(4), amps: -0.03, tempC: tempAt(s), soc: null });
    }
    await hh.DB.insertSamples(BOARD, rows as any);
    const { fig, vehicle, list } = await both(hh, vid, 'Wide car');
    // Before E40: { text: '—', hint: 'withheld' } on both.
    expect([fig.kind, fig.pct, fig.q.tier, fig.q.reason]).toEqual(['none', null, 'withheld', 'the range is wider than the Rough bar']);
    expect(fig.q.wideRangeFigure).toBeTruthy();
    expect(vehicle.text).toMatch(/^\d+%$/);
    expect(vehicle.hint).toBe('estimate, corrected for settling · 5h after engine off');
    expect(list).toEqual(vehicle);
    const vd = await vehicleChargeDetails(vid);
    expect(vd).toContain('Treat it as Rough or worse: the range is wider than the Rough bar.'); // E59 re-pin (tierText)
    expect(vd).not.toContain('Shown only with its range');
    expect(vd).toMatch(/Withheld Range \d+–\d+%/);
    const ld = await listChargeDetails('Wide car');
    expect(ld).toContain('Withheld · the range is wider than the Rough bar');
    expect(ld).toMatch(/Range \d+–\d+%/);
  });

  test('E40: the newest rest inside a ground test, an older rest usable: both screens show the older one with its age, and say why', async () => {
    const { h: hh, vid } = await car('Older rest car');
    // A 14 h rest 22-8 h ago, a drive, a 6 h rest 7-1 h ago, a drive; the log ends 40 min ago (no parked reading now).
    await restThenDrive(hh, NOW - 22 * H, 14);
    await restThenDrive(hh, NOW - 7 * H, 6);
    const { expectedAnnotationId } = require('../src/domain/dataQuality');
    const a = { device_id: BOARD, kind: 'GROUND_TEST', from_s: NOW - 7.5 * H, source: 'owner', detector: null };
    await hh.DB.upsertAnnotation({
      ...a, id: expectedAnnotationId(a), to_s: NOW - 50 * 60, detector_version: null, params: null, note: 'matrix E40',
      retracted_at: null, created_at: NOW - 3600, updated_at: NOW - 3600,
    } as any);
    const { f, fig, vehicle, list } = await both(hh, vid, 'Older rest car');
    expect(f.lastRest?.excluded).toMatch(/ground test/);
    expect(f.lastRest?.prior).toMatchObject({ drivenSince: true, tempValid: true, restedS: 14 * H });
    expect(NOW - f.lastRest!.prior!.epochS).toBe(8 * H);
    // Before E40: { text: '—', hint: 'withheld' } on both (the newest rest's exclusion).
    expect(fig.kind).toBe('last-rest');
    expect(fig.q.tier).not.toBe('withheld');
    expect(fig.newerRest).toBe('A newer rest, 60 min ago, gives no number: it is inside a data-quality window that excludes state of charge (ground test).');
    expect(vehicle.text).toMatch(/^\d+%$/);
    expect(vehicle.hint).toBe('last rest, 8 h ago · has been driven since');
    expect(list).toEqual(vehicle);
    // Details on both screens keep why the newer rest gives no number.
    expect(await vehicleChargeDetails(vid)).toContain(fig.newerRest);
    expect(await listChargeDetails('Older rest car')).toContain(fig.newerRest);
  });

  test('no battery: the board reads about 0 V', async () => {
    const { h: hh, vid } = await car('Bench car');
    const rows = [];
    for (let s = NOW - H; s <= NOW - 600; s += 60) rows.push({ epochS: s, volts: 0.003, amps: 0, tempC: tempAt(s), soc: null });
    await hh.DB.insertSamples(BOARD, rows as any);
    const { vehicle, list } = await both(hh, vid, 'Bench car');
    expect(vehicle).toMatchObject({ text: '—', hint: 'No battery connected' });
    // E46 A.9 row 12a: both screens word it from ui/statusWords, so the strict check is back: the same in every field.
    expect(list).toEqual(vehicle);
  });

  test('nothing measured yet', async () => {
    const { h: hh, vid } = await car('New car');
    const { vehicle, list } = await both(hh, vid, 'New car');
    expect(vehicle).toMatchObject({ text: '—', hint: 'No reading yet' });
    // E46 A.9 row 12a: both screens word it from ui/statusWords, so the strict check is back: the same in every field.
    expect(list).toEqual(vehicle);
  });

  test('a board that has moved to another car: no charge on the car it left, whatever its rows say', async () => {
    const { h: hh, vid, bid } = await car('Left car');
    await restThenDrive(hh, NOW - 21 * H, 16);
    const crank = {
      seq: 1, uptimeMs: 0, epochS: NOW - 4.5 * H, vRest: 12.6, vMin: 9.9, iPeak: -560, durationMs: 900, rInt: 0.0049, ccaEst: 600,
      tempC: 20, sampleCount: 4000, flags: 4, bucketMs: 0.256, prePoints: 250, vMax: null, iMax: null, iAtVmin: -560,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
    };
    await hh.DB.insertCranks(BOARD, { id: bid, startEpoch: null }, [crank as any]);
    const other = await hh.DB.createVehicle({ name: 'New home' });
    await hh.DB.upsertDevice({ device_id: BOARD, vehicle_id: other, transport: 'ble' });
    const { f, vehicle, list } = await both(hh, vid, 'Left car');
    expect(f.movedBoard).toBeTruthy();
    expect(vehicle).toMatchObject({ text: '—', hint: 'Monitor moved to another vehicle' });
    // E46 A.9 row 12a: both screens word it from ui/statusWords, so the strict check is back: the same in every field.
    expect(list).toEqual(vehicle);
  });
});

/* ------------------------------------------------------------------ the age, in words */

test('chargeAgoText: minutes, hours, days, then weeks (E35: "5 days ago, 20 hours ago")', () => {
  const { chargeAgoText } = require('../src/domain/socEstimation');
  expect(chargeAgoText(30)).toBe('1 min ago');
  expect(chargeAgoText(40 * 60)).toBe('40 min ago');
  expect(chargeAgoText(89 * 60)).toBe('89 min ago');
  expect(chargeAgoText(90 * 60)).toBe('2 h ago');
  expect(chargeAgoText(20.6 * 3600)).toBe('21 h ago');
  expect(chargeAgoText(35 * 3600)).toBe('35 h ago');
  expect(chargeAgoText(36 * 3600)).toBe('2 days ago');
  expect(chargeAgoText(5 * 86400)).toBe('5 days ago');
  expect(chargeAgoText(13.4 * 86400)).toBe('13 days ago');
  expect(chargeAgoText(13.6 * 86400)).toBe('2 weeks ago');
  expect(chargeAgoText(23 * 86400)).toBe('3 weeks ago');
  expect(chargeAgoText(200 * 86400)).toBe('29 weeks ago');
});
