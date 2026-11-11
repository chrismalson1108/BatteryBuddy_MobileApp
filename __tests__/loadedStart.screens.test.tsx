/**
 * LOADED STARTS on the screens (OPEN_WORK E34, approved by Chris 2026-11-11). The real records - 1c8f5733ce4a
 * "Silverback Corolla" #1 and #2 (REST_UNCERTAIN from 18.0 A and 10.6 A already flowing) and 441d644f733a #1 and
 * #2 (a re-crank 6 s later) - rendered through the crank screen, the vehicle screen's last-start card and the
 * history list. Their times are moved to "hours ago" with the real gaps and uptimes kept, so the screens list them;
 * the anchor in the admitted case is synthetic. A smoke test like partlyRecorded.screens.test.tsx.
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
import { Chemistry, type CrankEvent } from '../src/device/contract';
import { resistanceAt25C_Cdr } from '../src/domain/estimation';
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

const ROUTES = ['../src/app/vehicle/[id]', '../src/app/crank/[id]', '../src/app/history/[id]'];
const NOW = Math.floor(Date.now() / 1000);
const H = 3600;

/** 1c8f5733ce4a #1 and #2 as stored, #2 1941 s after #1 as recorded, #1 at `at`. */
const COROLLA_1 = (at: number): CrankEvent => ({
  seq: 1, uptimeMs: 1587377, epochS: at, vRest: 12.228548, vMin: 9.331, iPeak: -777, durationMs: 1862,
  rInt: 0.003834, ccaEst: 1311, tempC: 34.25, sampleCount: 7270, flags: 0x444e, bucketMs: 0.512, prePoints: 488,
  vMax: 12.339989, iMax: 30.428843, iAtVmin: -773.799988, tVminMs: -6, tIpeakMs: -7, tRecoverMs: 1363, tCatchMs: 1363,
});
const COROLLA_2 = (at: number): CrankEvent => ({
  seq: 2, uptimeMs: 3528794, epochS: at + 1941, vRest: 12.529508, vMin: 9.426, iPeak: -813, durationMs: 1579,
  rInt: 0.003879, ccaEst: 1373, tempC: 44.31, sampleCount: 6162, flags: 0x444e, bucketMs: 0.256, prePoints: 976,
  vMax: 12.538, iMax: 20.097544, iAtVmin: -810.700012, tVminMs: -5, tIpeakMs: -5, tRecoverMs: 996, tCatchMs: 1015,
});
/** 441d644f733a #1 and #2 as stored, 6 s apart. */
const L733A_1 = (at: number): CrankEvent => ({
  seq: 1, uptimeMs: 512558, epochS: at, vRest: 12.693978, vMin: 8.458, iPeak: -873.799988, durationMs: 1074,
  rInt: 0.004848, ccaEst: 1133, tempC: 46.5, sampleCount: 4188, flags: 6, bucketMs: 0.256, prePoints: 976,
  vMax: 13.001885, iMax: 60.232838, iAtVmin: -873.799988, tVminMs: -4, tIpeakMs: -4, tRecoverMs: 554, tCatchMs: 559,
});
const L733A_2 = (at: number): CrankEvent => ({
  seq: 2, uptimeMs: 518270, epochS: at + 6, vRest: 12.533703, vMin: 8.361, iPeak: -855.599976, durationMs: 1313,
  rInt: 0.004877, ccaEst: 1093, tempC: 46.69, sampleCount: 5121, flags: 14, bucketMs: 0.256, prePoints: 976,
  vMax: 12.433973, iMax: 12.236883, iAtVmin: -855.599976, tVminMs: -3, tIpeakMs: -3, tRecoverMs: 727, tCatchMs: 1006,
});

/** A vehicle of its own: rows in SQLite, and a fleet summary the screens read, with no anchors unless given. */
async function addVehicle(dev: string, cranks: CrankEvent[], anchors: unknown[] = []): Promise<{ vid: string }> {
  const vid = `veh-${dev}`;
  const bid = `bat-${dev}`;
  const base = fixtureStore.getState().fleet[0];
  await DB.createVehicle({ id: vid, name: `Car ${dev}` });
  await DB.createBattery({ id: bid, vehicle_id: vid, device_id: dev, chemistry: Chemistry.Flooded, rated_cca: 680, rated_ah: 60, installed_at: NOW - 200 * 86400 });
  await DB.upsertDevice({ device_id: dev, vehicle_id: vid, firmware: '0.46.0', hardware: 'V2', transport: 'ble', peripheral_id: `p-${dev}`, last_seen_at: NOW, zeroed: 1 });
  await DB.insertCranks(dev, { id: bid, startEpoch: null }, cranks);
  const summary = {
    ...base,
    vehicle: { ...base.vehicle, id: vid, name: `Car ${dev}` },
    battery: { ...base.battery, id: bid, vehicle_id: vid, device_id: dev, rated_cca: 680, rated_ah: 60, chemistry: Chemistry.Flooded },
    device: { ...base.device, device_id: dev, vehicle_id: vid, firmware: '0.46.0', peripheral_id: `p-${dev}` },
    soh: null, sohProvisional: null, socState: null, lastSample: null, crankAnchors: anchors, earlierBoards: undefined,
  };
  fixtureStore.setState({ fleet: [summary], activeDeviceId: 'none-connected', transport: null });
  return { vid };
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

describe('the crank screen', () => {
  it('Corolla #2 with no rested reading: R from the change in current, the loaded sentence, refused for health "loaded-no-anchor"', async () => {
    const dev = 'loaded000001';
    const at = NOW - 6 * H;
    const { vid } = await addVehicle(dev, [COROLLA_1(at), COROLLA_2(at)]);
    setParams({ id: `${dev}:2`, vehicle: vid });
    const C = require('../src/app/crank/[id]').default;
    const text = flat(await mount(<C />));
    // The formula is the arithmetic of the R shown: dI from the 10.6 A already flowing.
    expect(text).toContain('R = ΔV / ΔI = 3.104 V ÷ 800 A = 3.88 ± 0.19 mΩ');
    expect(text).toContain('Measured from a loaded start: about 10.6 A was already flowing when the starter engaged, so the change in current is taken from that. ΔI = 810.7 A at the dip − 10.6 A already flowing = 800.1 A.');
    expect(text).not.toContain('No resistance is shown for this start');
    // Its charge: no rested reading, so not graded - and the screen says so, and that the health figure leaves it out.
    expect(text).toContain('Not a health measurement: This start was made with a load already flowing, so its rest voltage was read under load');
    expect(text).toContain('The health figure leaves this start out.');
    // R25 is the same measurement normalised for temperature, shown with R; only the CCA waits for the health gate.
    expect(text).toContain(`Resistance at 25 °C ${(resistanceAt25C_Cdr(0.003879, 44.31) * 1000).toFixed(2)} mΩ (CDR temperature curve)`);
    expect(text).toMatch(/Implied cranking ability not from a start the health figure refuses/);
    expect(text).toContain('A load was already drawing current when the starter engaged, so the rest voltage was read under load.');
    expect(text).not.toContain('softer than usual');
  });

  it('Corolla #2 with a rested reading 3 h before: admitted - R25 and the CCA are given', async () => {
    const dev = 'loaded000002';
    const at = NOW - 6 * H;
    const anchor = { epochS: at + 1941 - 3 * H, volts: 12.95, tempC: 25, restedS: 8 * H };
    const { vid } = await addVehicle(dev, [COROLLA_1(at), COROLLA_2(at)], [anchor]);
    setParams({ id: `${dev}:2`, vehicle: vid });
    const C = require('../src/app/crank/[id]').default;
    const text = flat(await mount(<C />));
    expect(text).toContain('3.104 V ÷ 800 A = 3.88 ± 0.19 mΩ');
    expect(text).toContain(`Resistance at 25 °C ${(resistanceAt25C_Cdr(0.003879, 44.31) * 1000).toFixed(2)} mΩ (CDR temperature curve)`);
    expect(text).toMatch(/Implied cranking ability \d+–\d+ CCA/);
    expect(text).not.toContain('Not a health measurement');
  });

  it('733a #2, the 6 s re-crank: no resistance, and the sentence names the reason', async () => {
    const dev = 'loaded000003';
    const at = NOW - 8 * H;
    const { vid } = await addVehicle(dev, [L733A_1(at), L733A_2(at)]);
    setParams({ id: `${dev}:2`, vehicle: vid });
    const C = require('../src/app/crank/[id]').default;
    const text = flat(await mount(<C />));
    expect(text).toContain('No resistance is shown for this start. The board flagged its rest as uncertain. It came 6 s after the previous start, so the battery was still recovering. The health figure leaves this start out.');
    expect(text).toContain('R = ΔV / ΔI = 4.173 V ÷ 856 A = —');
    expect(text).not.toContain('Resistance at 25 °C');
    expect(text).not.toContain('Measured from a loaded start');
  });

  it('733a #2 when the provisional figure shown reads it: the sentence says so instead', async () => {
    const dev = 'loaded000004';
    const at = NOW - 8 * H;
    const { vid } = await addVehicle(dev, [L733A_1(at), L733A_2(at)]);
    const s = fixtureStore.getState().fleet[0];
    fixtureStore.setState({ fleet: [{ ...s, sohProvisional: { soh: 0.8, estimatedCca: 500, reason: 'r', lo: null, hi: null, source: 'soft', q: null, n: 1, seqs: [2] } }] });
    setParams({ id: `${dev}:2`, vehicle: vid });
    const C = require('../src/app/crank/[id]').default;
    const text = flat(await mount(<C />));
    expect(text).toContain('It came 6 s after the previous start, so the battery was still recovering. The health figure shown for this vehicle is provisional and does read this start');
  });
});

describe('the vehicle screen and the history list', () => {
  it('the last start\'s card gives a loaded start\'s R, marked "loaded start"', async () => {
    const dev = 'loaded000005';
    const at = NOW - 5 * H;
    const { vid } = await addVehicle(dev, [COROLLA_1(at), COROLLA_2(at)]);
    setParams({ id: vid });
    const V = require('../src/app/vehicle/[id]').default;
    const r = await mount(<V />);
    const { CrankCard } = require('../src/app/vehicle/[id]');
    const card = r.root.findByType(CrankCard);
    const res = card.findAll((n) => n.props && n.props.label === 'Resistance' && 'value' in n.props)[0].props;
    expect([res.value, res.hint]).toEqual(['3.9', 'loaded start']);
  });

  it('the history list gives both loaded starts their R with the marker; a re-crank\'s row stays "rest uncertain"', async () => {
    const dev = 'loaded000006';
    const at = NOW - 30 * H;
    const { vid } = await addVehicle(dev, [COROLLA_1(at), COROLLA_2(at), { ...L733A_2(at + 4 * H), seq: 3, epochS: at + 1941 + 30 }]);
    setParams({ id: vid });
    const Hst = require('../src/app/history/[id]').default;
    const text = flat(await mount(<Hst />, false));
    expect(text).toContain('3.8 mΩ loaded start');
    expect(text).toContain('3.9 mΩ loaded start');
    // #3: REST_UNCERTAIN 30 s after #2, a re-crank: no R.
    expect(text).toMatch(/rest uncertain/);
  });
});
