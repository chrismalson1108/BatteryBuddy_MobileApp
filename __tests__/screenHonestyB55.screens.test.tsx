/**
 * B5.5 SCREEN-HONESTY: the release blockers the Simulator check (attempt 3, artifacts/ui/attempt3) found, each
 * rendered and asserted on the sentence whose presence or absence IS the fix. Every case fails on 738248a.
 *
 *   - NEW-1 on the REAL Falcon record (backtest fixture 441d644f7402_20260925_20261002, read through
 *     test-support/backtest/load.ts and written into SQLite with src/db's own writers, the app's own
 *     KNOWN_ANNOTATIONS seeded as the app seeds them): the 09-28 rest lies inside CLOCK_UNRELIABLE and across the
 *     INTERLEAVED / MULTISTREAM windows, so no surface may turn it into a charge or an open-circuit voltage - the
 *     vehicle screen's gauge, its SoC methods panel and its OCV panel, the home card, the rests list and the rest
 *     detail. These are IN-SAMPLE REGRESSION PINS on that one record (not accuracy evidence): what the screens
 *     withhold and say, never a figure.
 *   - NEW-2 trips list: a "Not a start" fault and a 0.00 V capture are not listed as starts, and the caption
 *     claims "full crank measurements" only when every listed start is one (synthetic rows, the real cases' shape).
 *   - m1 crank detail: the current's tier, and no green "Lowest" with no verdict.
 *   - m2 crank detail: an excluded current is not printed in the formula or the "Not a start" prose.
 *
 * A smoke test like screens.smoke.test.tsx: the router, the radio and the cloud are mocked.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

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
import { FIXTURE_CRANKS, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { loadFixture } from '../test-support/backtest/load';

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
async function mount(el: React.ReactElement): Promise<ReactTestRenderer> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  const r = tree as unknown as ReactTestRenderer;
  mounted.add(r);
  await settle();
  await openVehicleDisclosures(r);
  await settle();
  return r;
}
async function render(el: React.ReactElement): Promise<string> {
  const r = await mount(el);
  const json = r.toJSON();
  expect(json).not.toBeNull();
  return textOf(json).replace(/\s+/g, ' ');
}

const ROUTES = [
  '../src/app/vehicle/[id]', '../src/app/rest/[id]', '../src/app/rests/[id]', '../src/app/crank/[id]',
  '../src/app/(tabs)/trips', '../src/app/(tabs)/index',
];

const NOW = Math.floor(Date.now() / 1000);
const H = 3600;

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
function only(summary: any, extra: Record<string, unknown> = {}) {
  fixtureStore.setState({ fleet: [summary], activeDeviceId: 'none-connected', transport: null, ...extra });
}
const crankAt = (seq: number, epochS: number, over: Record<string, unknown> = {}) => ({
  ...FIXTURE_CRANKS[1], seq, epochS, vRest: 12.6, vMin: 8.4, iPeak: -820, iAtVmin: -800, rInt: 0.00525, tempC: 39,
  flags: CFlag.TEMP_VALID, ...over,
});
const owner = (dev: string, kind: string, from_s: number, to_s: number | null) => ({
  id: `${dev}:${kind}:${from_s}`, device_id: dev, kind, from_s, to_s, source: 'owner', detector: null, detector_version: null,
  params: null, note: 'B5.5 test', retracted_at: null, created_at: NOW, updated_at: NOW,
}) as any;

/* ------------------------------------------------------------------ the Falcon, from the real record */

const F7402 = '441d644f7402_20260925_20261002';
const FALCON = '441d644f7402';

/** The Falcon's record in SQLite, as the Simulator was seeded (every sample as logged, the app's own annotations). */
async function seedFalcon(): Promise<{ vid: string; summary: any }> {
  const fx = loadFixture(F7402);
  const vid = 'veh-falcon-b55';
  const bid = fx.header.battery.id;
  await DB.createVehicle({ id: vid, name: 'Millennium Falcon' });
  await DB.createBattery({
    id: bid, vehicle_id: vid, device_id: FALCON, chemistry: fx.header.battery.chemistry,
    rated_cca: fx.header.battery.rated_cca, rated_ah: fx.header.battery.rated_ah, installed_at: fx.header.battery.installed_at,
  });
  await DB.upsertDevice({ device_id: FALCON, vehicle_id: vid, firmware: '0.30.1', hardware: 'V2', transport: 'ble', peripheral_id: null, last_seen_at: fx.header.period.to_s, zeroed: 1 } as any);
  await DB.insertSamples(FALCON, fx.samples
    .filter((s) => s.volts != null && s.amps != null)
    .map((s) => ({ epochS: s.board_epoch_s, volts: s.volts as number, amps: s.amps as number, tempC: s.temp_raw, soc: s.soc })) as any);
  await DB.insertCranks(FALCON, { id: bid, startEpoch: null }, fx.cranks.map(({ batteryId: _b, ctx: _c, row: _r, ...c }) => c) as any);
  await DB.insertCloudEstimatorStates(fx.estimator as any);
  await DB.insertCloudCalibrations(fx.calibration.map((c) => ({ ...c, device_id: FALCON })));
  for (const o of [...fx.ocvReadings].sort((a, b) => a.epoch_s - b.epoch_s)) {
    // eslint-disable-next-line no-await-in-loop
    await DB.recordOcv(FALCON, { epochS: o.epoch_s, volts: o.volts, tempC: o.temp_c, soc: o.soc, restedS: o.rested_s, firmware: null }, 0);
  }
  await require('../src/lib/dq').seedKnownAnnotations();
  // The home card's inputs, built by the store's own charge block (fleetCharge) on this record.
  const device = (await DB.getDeviceForVehicle(vid))!;
  const ocv = await DB.listOcv(FALCON, 0, 50);
  const { vehicleCharge } = require('../src/state/fleetCharge');
  const vc = await vehicleCharge({ device, chem: fx.header.battery.chemistry, ocv, nowS: NOW });
  const base = fixtureStore.getState().fleet[0];
  const battery = await DB.currentBattery(vid);
  const summary = {
    ...base, vehicle: { ...base.vehicle, id: vid, name: 'Millennium Falcon' }, battery, device,
    soh: null, sohProvisional: null, socState: vc.socState, lastSample: vc.lastSample, lastRest: vc.lastRest,
    chargeInputs: vc.chargeInputs, legacySeed: vc.legacySeed ?? null, tempValid: undefined,
  };
  return { vid, summary };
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

describe('NEW-1: no surface turns the Falcon\'s excluded 09-28 rest into a charge or an open-circuit voltage', () => {
  let falcon: { vid: string; summary: any };
  beforeAll(async () => { falcon = await seedFalcon(); }, 240_000);
  const WINDOW = 'inside a data-quality window that excludes resting voltage (clock unreliable';

  it('the vehicle screen: no charge figure, no BCI percentage, no CDR or measured-12 h volts; the window named', async () => {
    only(falcon.summary);
    setParams({ id: falcon.vid });
    const V = require('../src/app/vehicle/[id]').default;
    const text = await render(<V />);
    // The rest the screen quotes is the 09-28 one (the resting card's figures, still shown as volts).
    expect(text).toContain('12.151');
    // Gauge: no "35 %", no "last rest, 3 weeks ago" (E35's wording; it read "23 d ago"); withheld with the window.
    expect(text).not.toMatch(/State of charge\s+\d/);
    expect(text).not.toMatch(/Implies\s+\d/);
    expect(text).not.toMatch(/last rest, \d+ (d|days?|weeks?) ago/);
    expect(text).toContain('last rest withheld');
    expect(text).toContain(`the last rest is ${WINDOW}`);
    // SoC methods panel: the rested row withheld with the same reason, no number.
    expect(text).toContain('Rested voltage (BCI curve, 25 °C-corrected) — Not shown: the reading is inside a data-quality window that excludes resting voltage (clock unreliable');
    // The window is named once on the gauge (its "No number" line), not again in its detail.
    expect(text).toContain(`No number: the last rest is ${WINDOW}`);
    // OCV panel: no CDR 12.272 V, no measured 12.161 / 12.156 V, no "so far"; withheld with the window.
    expect(text).not.toContain('12.272');
    expect(text).not.toContain('12.161');
    expect(text).not.toContain('12.156');
    expect(text).not.toMatch(/of rest so far/);
    expect(text).toContain(`Withheld: this rest is ${WINDOW}`);
    // The resting card keeps its own withholding (B4.5), unchanged.
    expect(text).toContain(`withheld - ${WINDOW}`);
  });

  it('the home card: withheld, with the vehicle screen\'s reason', async () => {
    expect(falcon.summary.lastRest?.excluded).toMatch(/^inside a data-quality window that excludes resting voltage \(clock unreliable/);
    only(falcon.summary);
    const I = require('../src/app/(tabs)/index').default;
    const text = await render(<I />);
    expect(text).not.toMatch(/State of charge\s+\d/);
    expect(text).toContain(`Withheld · the last rest is ${WINDOW}`);
  });

  it('the rests list and the rest detail: no percentage from that rest, the same reason', async () => {
    only(falcon.summary);
    const { loadRestsQualified } = require('../src/lib/restsData');
    const q = await loadRestsQualified(FALCON, { chemistry: Chemistry.Flooded });
    const withBest = q.rests.filter((r: any) => r.best);
    expect(withBest.length).toBeGreaterThan(0);
    // Every rest on this record lies inside CLOCK_UNRELIABLE: none keeps a charge figure.
    for (const r of withBest) {
      expect(r.best.restExcluded).toMatch(/^inside a data-quality window that excludes resting voltage \(clock unreliable/);
      expect(r.best.quality.socQ.tier).toBe('withheld');
    }
    setParams({ id: falcon.vid });
    const L = require('../src/app/rests/[id]').default;
    const list = await render(<L />);
    expect(list).not.toMatch(/≈\s?\d+\s?%/);
    expect(list).toContain(`no charge figure - the reading is ${WINDOW}`);
    // Round 6: a rest whose log ended weeks ago is not "so far" on the list (restInProgress, the vehicle panel's rule).
    expect(list).not.toMatch(/so far/);
    expect(list).toContain('then the log stops');
    const rest = withBest[withBest.length - 1];
    setParams({ id: `${FALCON}:${rest.id}`, at: String(rest.best.atS) });
    const R = require('../src/app/rest/[id]').default;
    const detail = await render(<R />);
    expect(detail).toContain(`withheld - ${WINDOW}`);
    expect(detail).not.toMatch(/Implies \d/);
    expect(detail).not.toMatch(/points? of charge/);
    // Its open-circuit estimates are withheld as on the vehicle screen (the CDR's 12.272 V is not printed).
    expect(detail).toContain(`Withheld: this rest is ${WINDOW}`);
    expect(detail).not.toContain('12.272');
    // Round 6: the newest (log-ended) rest's detail is not "so far" either.
    const newest = q.rests.find((r: any) => r.ongoing);
    expect(newest).toBeTruthy();
    setParams({ id: `${FALCON}:${newest.id}`, ...(newest.best ? { at: String(newest.best.atS) } : {}) });
    const newestDetail = await render(<R />);
    expect(newestDetail).not.toMatch(/so far/);
    expect(newestDetail).toContain('then the log stops');
  });
});

/* ------------------------------------------------------------------ round 6: 733a's ground-test rest at the frozen temperature */

describe('round 6: 733a\'s newest settled rest (inside GROUND_TEST, at the frozen 19.6 °C) names both causes', () => {
  const F733A = '441d644f733a_20260929_20261020';
  const DEV733A = '441d644f733a';
  let car: { vid: string; summary: any };
  beforeAll(async () => {
    const fx = loadFixture(F733A);
    const vid = 'veh-733a-b55';
    const bid = fx.header.battery.id;
    await DB.createVehicle({ id: vid, name: 'Car 733a' });
    await DB.createBattery({
      id: bid, vehicle_id: vid, device_id: DEV733A, chemistry: fx.header.battery.chemistry,
      rated_cca: fx.header.battery.rated_cca, rated_ah: fx.header.battery.rated_ah, installed_at: fx.header.battery.installed_at,
    });
    await DB.upsertDevice({ device_id: DEV733A, vehicle_id: vid, firmware: '0.30.1', hardware: 'V2', transport: 'ble', peripheral_id: null, last_seen_at: fx.header.period.to_s, zeroed: 1 } as any);
    await DB.insertSamples(DEV733A, fx.samples
      .filter((x) => x.volts != null && x.amps != null)
      .map((x) => ({ epochS: x.board_epoch_s, volts: x.volts as number, amps: x.amps as number, tempC: x.temp_raw, soc: x.soc })) as any);
    await DB.insertCloudEstimatorStates(fx.estimator as any);
    await DB.insertCloudCalibrations(fx.calibration.map((c) => ({ ...c, device_id: DEV733A })));
    for (const o of [...fx.ocvReadings].sort((a, b) => a.epoch_s - b.epoch_s)) {
      // eslint-disable-next-line no-await-in-loop
      await DB.recordOcv(DEV733A, { epochS: o.epoch_s, volts: o.volts, tempC: o.temp_c, soc: o.soc, restedS: o.rested_s, firmware: null }, 0);
    }
    await require('../src/lib/dq').seedKnownAnnotations();
    const device = (await DB.getDeviceForVehicle(vid))!;
    const base = fixtureStore.getState().fleet[0];
    // E35: the gauge reads the fleet summary's last rest (domain/shownCharge.ts), which the store's charge block builds
    // with the vehicle screen's own loader, so the summary carries the one fleetCharge builds on this record (it said
    // `lastRest: null` while the screen built its own). No count, no current reading and no inputs, as before.
    const { vehicleCharge } = require('../src/state/fleetCharge');
    const vc = await vehicleCharge({ device, chem: fx.header.battery.chemistry, ocv: await DB.listOcv(DEV733A, 0, 50), nowS: NOW });
    car = {
      vid,
      summary: {
        ...base, vehicle: { ...base.vehicle, id: vid, name: 'Car 733a' }, battery: await DB.currentBattery(vid), device,
        soh: null, sohProvisional: null, socState: null, lastSample: null, lastRest: vc.lastRest, chargeInputs: null, tempValid: undefined,
      },
    };
  }, 240_000);

  it('the gauge and the resting card: withheld for the ground test AND the unmeasured temperature, with the sensor remedy', async () => {
    only(car.summary);
    setParams({ id: car.vid });
    const V = require('../src/app/vehicle/[id]').default;
    const text = await render(<V />);
    const GT = 'inside a data-quality window that excludes state of charge (ground test)';
    // IN-SAMPLE REGRESSION PIN on the 733a record (what is withheld and said, not accuracy evidence).
    // RE-PINNED (OPEN_WORK E40, Chris 2026-11-11: "It should always be showing the latest SOC"). This rest still gives
    // no number, for both causes, on the resting card and in the gauge's Details. Before E40 the gauge read '—' with
    // "No number: the last rest is <GT>, and the temperature was not measured". Now it quotes the newest OLDER rest that
    // has a figure - the board's 12-hour reading of 10-16 (12.551 V at a measured 44.4 °C), 4 weeks old - with its own
    // age, and Details names both causes for the newer rest and keeps its sensor remedy.
    expect(car.summary.lastRest.prior).toMatchObject({ epochS: 1792100027, restedS: 43200, tempValid: true });
    // ⚠️ THE AGES FOLLOW THE CLOCK, NOT THE DAY THIS WAS WRITTEN. The fixture's rests are fixed (10-16, 10-20) and the
    // screen ages them against the real now, so a pinned "3 weeks ago" broke when 10-20 turned four weeks old
    // (2026-11-15). Each age is worked out the way the screen words it (chargeAgoText), from the same records, so the
    // sentence is still pinned word for word.
    const { chargeAgoText } = require('../src/domain/socEstimation');
    const newerAgo = chargeAgoText(NOW - car.summary.lastRest.epochS);
    const priorAgo = chargeAgoText(NOW - car.summary.lastRest.prior.epochS);
    expect(text).toContain(`A newer rest, ${newerAgo}, gives no number: it is ${GT}, and its temperature was not a measurement.`);
    // E46 P1a (spec A.8.2: chargeWords first, then the age hint): the plain words sit between the number and its age.
    expect(text).toMatch(new RegExp(`State of charge\\s+\\d+%\\s+(Well charged|Partly charged|Low - drive or charge it soon)\\s+last rest, ${priorAgo} · has been driven since`));
    expect(text).toContain(`withheld - ${GT}; the temperature was not measured either`);
    expect(text).toMatch(/To improve: [^]*Fix or replace the temperature sensor\./);
    expect(text).not.toMatch(/Implies\s+\d/);
  });
});

/* ------------------------------------------------------------------ NEW-2 */

describe('NEW-2: the trips list does not call a fault or a 0.00 V capture a start', () => {
  const T = () => require('../src/app/(tabs)/trips').default;

  it('a "Not a start" fault and a 0.00 V capture are listed apart, with their reasons; the caption fits the starts', async () => {
    const dev = 'b55trip00001';
    const { summary } = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [
      // 733a #80's shape: an 11.8 V dip with the current read INTO the battery at the +1200 A rail.
      crankAt(1, NOW - 30 * H, { vRest: 12.656, vMin: 11.80, iPeak: -0.41, iAtVmin: 1200, rInt: 0.0007, flags: CFlag.TEMP_VALID | CFlag.NO_START | CFlag.REST_UNCERTAIN }),
      // The Falcon's 09-25 bench capture: 0.00 V, -0.4 A.
      crankAt(2, NOW - 20 * H, { vRest: 12.06, vMin: 0.002, iPeak: -0.41, iAtVmin: -0.18, rInt: null, flags: CFlag.TEMP_VALID | CFlag.NO_START }),
      // An ordinary start with no drive after it.
      crankAt(3, NOW - 10 * H),
    ] as any);
    only(summary);
    const Tr = T();
    const text = await render(<Tr />);
    expect(text).toContain('1 start with no drive');
    expect(text).toContain('They are full crank measurements either way.');
    // E46 A.8.5: the foot row is "records that were not a start" everywhere (was "events that were not a start").
    expect(text).toContain('2 records that were not a start');
    expect(text).toContain('not a start - the current sensor read current flowing into the battery, a fault in the monitor');
    expect(text).toContain('not a start - the voltage fell to 0.00 V, which no battery does');
    expect(text).not.toContain('3 starts with no drive');
  });

  it('a start that is not a full measurement says why, and the caption no longer claims it is one', async () => {
    const dev = 'b55trip00002';
    const { summary } = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [
      crankAt(1, NOW - 30 * H, { flags: CFlag.TEMP_VALID | CFlag.NO_START, tCatchMs: null }),
      crankAt(2, NOW - 10 * H),
    ] as any);
    only(summary);
    const Tr = T();
    const text = await render(<Tr />);
    expect(text).toContain('2 starts with no drive');
    expect(text).not.toContain('They are full crank measurements either way.');
    expect(text).toContain('1 of them is a full crank measurement; the others say why.');
    expect(text).toContain('not a full crank measurement - no start');
  });
});

/* ------------------------------------------------------------------ m1 / m2 */

describe('m1 / m2: the crank detail', () => {
  const C = () => require('../src/app/crank/[id]').default;
  const statColor = (r: ReactTestRenderer, label: string) => {
    const hits = r.root.findAll((n) => n.props && n.props.label === label && 'value' in n.props);
    expect(hits.length).toBeGreaterThan(0);
    return hits[0].props.color;
  };

  it('m1: an ordinary start (#95\'s shape) gives its currents the vehicle card\'s tier; "Lowest" is not green with no verdict', async () => {
    const dev = 'b55crnk00001';
    const { summary } = await addVehicle(dev);
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, NOW - 5 * H, { vRest: 12.414, vMin: 7.841, iPeak: -828.9, iAtVmin: -828.1, iMax: 57 })] as any);
    only(summary);
    setParams({ id: `${dev}:1` });
    const Cs = C();
    const r = await mount(<Cs />);
    const text = textOf(r.toJSON()).replace(/\s+/g, ' ');
    // Chris, 2026-10-22: the crank screens take the shunt at face value - the caveat is hidden (crankShown.SHOW_SHUNT_CAVEAT); the tier itself is unchanged.
    expect(text).not.toContain('shunt value has not been checked');
    // No waveform here, so no weak/normal verdict: the neutral colour, never the theme's good green.
    expect(statColor(r, 'Lowest')).toBeUndefined();
  });

  it('m2: a ground-test start (#85\'s shape): the formula prints no current', async () => {
    const dev = 'b55crnk00002';
    const { summary } = await addVehicle(dev);
    const at = NOW - 6 * H;
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, at, { vRest: 12.392, vMin: 7.74, iPeak: -834.1, iAtVmin: -833.5, rInt: 0.00561 })] as any);
    await DB.upsertAnnotation(owner(dev, 'GROUND_TEST', at - H, at + H));
    only(summary);
    setParams({ id: `${dev}:1` });
    const Cs = C();
    const text = await render(<Cs />);
    expect(text).toMatch(/R = ΔV \/ ΔI = 4\.652 V ÷ — = —/);
    expect(text).not.toContain('834 A =');
    // The stats keep the figure with its mark (unchanged); the tier line is not printed for a marked current.
    expect(text).toMatch(/At the dip 834 A not a measurement \(ground test window\)/);
    expect(text).not.toContain('all three currents above');
  });

  it('m2: a "Not a start" fault on the rail inside the ground test (#80\'s shape): no "(1200 A)" in its explanation', async () => {
    const dev = 'b55crnk00003';
    const { summary } = await addVehicle(dev);
    const at = NOW - 7 * H;
    await DB.insertCranks(dev, { id: `bat-${dev}`, startEpoch: null }, [crankAt(1, at, { vRest: 11.906, vMin: 11.802, iPeak: -0.41, iAtVmin: 1200, rInt: 0, flags: CFlag.TEMP_VALID | CFlag.NO_START | CFlag.REST_UNCERTAIN | CFlag.CURRENT_CLIPPED })] as any);
    await DB.upsertAnnotation(owner(dev, 'GROUND_TEST', at - H, at + H));
    only(summary);
    setParams({ id: `${dev}:1` });
    const Cs = C();
    const text = await render(<Cs />);
    expect(text).toContain('Not a start');
    expect(text).not.toContain('(1200 A)');
    expect(text).toContain('the current sensor read current flowing INTO the battery (the value is not a measurement (ground test window))');
  });
});
