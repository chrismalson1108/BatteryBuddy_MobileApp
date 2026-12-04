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
import { computeSoh, resistanceAt25C_Cdr, withStartGaps } from '../src/domain/estimation';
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
/** 1c8f5733ce4a #3 as stored: 2026-11-11 12:58 CST after about 17 h parked; REST_8H and REST_UNCERTAIN (10.7 A pre-load). */
const COROLLA_3 = (at: number): CrankEvent => ({
  seq: 3, uptimeMs: 66044752, epochS: at, vRest: 12.317595, vMin: 9.229, iPeak: -804.5, durationMs: 1561,
  rInt: 0.003952, ccaEst: 1295, tempC: 32, sampleCount: 6092, flags: 17614, bucketMs: 0.256, prePoints: 976,
  vMax: 12.326, iMax: 18.316414, iAtVmin: -792.200012, tVminMs: -4, tIpeakMs: -5, tRecoverMs: 945, tCatchMs: 1106,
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
    // E46 QA defect 16: the caveat says what it needs in plain words, not "the charge the health gate needs".
    expect(text).toContain('The health figure also needs the battery\'s charge, and that comes only from a rested reading before the start, never from this voltage.');
    expect(text).not.toContain('health gate');
    expect(text).not.toContain('softer than usual');
  });

  it('Corolla #3 after 17 h parked: the caveat says the battery had rested (REST_8H) and that the load was at the start', async () => {
    const dev = 'loaded000083';
    const at = NOW - 30 * H;
    const { vid } = await addVehicle(dev, [COROLLA_1(at), COROLLA_2(at), COROLLA_3(at + 17 * H + 2 * 1941)]);
    setParams({ id: `${dev}:3`, vehicle: vid });
    const C = require('../src/app/crank/[id]').default;
    const text = flat(await mount(<C />));
    expect(text).toContain('Measured from a loaded start: about 10.7 A was already flowing when the starter engaged');
    expect(text).toContain('The car had been parked for 8 hours or more before this start, so the battery itself had rested. But a load was already drawing current when the starter engaged, so the rest voltage was read under load.');
    expect(text).not.toContain('had not been at rest long');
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

/*
 * PR #118 ship-gate review, finding 118-1. R25 is shown wherever R is - a start refused only for its charge included -
 * and NEVER at a temperature the screen refuses or doubts. The reviewer's contradiction: a start refused
 * 'temp-implausible' (on first view, before markCrankContext's TEMP_INVALID row is read back; or from the hourly
 * rollups, which write none) showed an R25 normalised at the very temperature its refusal sentence calls spurious.
 * The temperatures and logs below are synthetic; the cranks are Corolla #1 and #2 as stored.
 */
describe('review 118-1: R25 on the crank screen', () => {
  const R25_VALUE = /Resistance at 25 °C \d+\.\d\d mΩ/;
  const r25Text = (r: number, t: number) => `Resistance at 25 °C ${(resistanceAt25C_Cdr(r, t) * 1000).toFixed(2)} mΩ (CDR temperature curve)`;
  const corollaAt = (at: number) => [COROLLA_1(at), COROLLA_2(at)];
  async function crankText(dev: string, seq: number, vid: string): Promise<string> {
    setParams({ id: `${dev}:${seq}`, vehicle: vid });
    const C = require('../src/app/crank/[id]').default;
    return flat(await mount(<C />));
  }
  const ann = (dev: string, kind: string, fromS: number, toS: number) => ({
    id: `${dev}:${kind}:${fromS}`, device_id: dev, kind, from_s: fromS, to_s: toS, source: 'owner', detector: null,
    detector_version: null, params: null, note: 'review 118-1 test', retracted_at: null, created_at: NOW, updated_at: NOW,
  } as any);

  it('Corolla #1 and #2 (loaded, no rested reading, refused "loaded-no-anchor"): R25 shown with R', async () => {
    const dev = 'loaded000011';
    const at = NOW - 6 * H;
    const { vid } = await addVehicle(dev, corollaAt(at));
    const t1 = await crankText(dev, 1, vid);
    expect(t1).toContain('Not a health measurement: This start was made with a load already flowing');
    expect(t1).toContain(r25Text(0.003834, 34.25));
    const t2 = await crankText(dev, 2, vid);
    expect(t2).toContain('Not a health measurement: This start was made with a load already flowing');
    expect(t2).toContain(r25Text(0.003879, 44.31));
  });

  it('a start refused only for its charge ("below-soc-gate"): R25 shown, the CCA still withheld', async () => {
    const dev = 'loaded000012';
    const at = NOW - 6 * H;
    // A rested reading 3 h before #2 at 12.30 V: a flooded battery well under 70 %.
    const low = { epochS: at + 1941 - 3 * H, volts: 12.3, tempC: 25, restedS: 8 * H };
    const { vid } = await addVehicle(dev, corollaAt(at), [low]);
    const text = await crankText(dev, 2, vid);
    expect(text).toMatch(/Not a health measurement: This crank was taken at about \d+% charge, below the 70%/);
    expect(text).toContain(r25Text(0.003879, 44.31));
    expect(text).toMatch(/Implied cranking ability not from a start the health figure refuses/);
  });

  it('"temp-implausible" on first view, before the TEMP_INVALID row is read back: no R25 - then "dq-temperature", still none', async () => {
    const dev = 'loaded000013';
    const at = NOW - 6 * H;
    const t2 = at + 1941;
    const { vid } = await addVehicle(dev, corollaAt(at));
    // Ten log rows at 20 °C in the ten minutes before #2 (44.31 °C): 24 °C off, more than the 15 °C bar.
    await DB.insertSamples(dev, Array.from({ length: 10 }, (_, k) => ({ epochS: t2 - 590 + k * 60, volts: 12.55, amps: -0.4, tempC: 20, soc: null })));
    expect((await DB.listAnnotations(dev)).filter((a) => a.kind === 'TEMP_INVALID')).toHaveLength(0);
    const first = await crankText(dev, 2, vid);
    expect(first).toContain('Not a health measurement: The temperature recorded with this crank (44.3 °C) is more than 15 °C from the monitor\'s own readings in the ten minutes before it (20.0 °C), so it is treated as a spurious read');
    // R is still a measurement and still shown; its 25 °C figure is not, at the temperature just called spurious.
    expect(first).toContain('3.104 V ÷ 800 A = 3.88 ± 0.19 mΩ');
    expect(first).not.toMatch(R25_VALUE);
    expect(first).toContain('Resistance at 25 °C not at a temperature treated as a spurious read');
    // The verdict was written as a TEMP_INVALID point (markCrankContext): read back, it refuses as dq-temperature.
    expect((await DB.listAnnotations(dev)).filter((a) => a.kind === 'TEMP_INVALID')).toHaveLength(1);
    const again = await crankText(dev, 2, vid);
    expect(again).toContain('Not a health measurement: The monitor\'s temperature at this crank is not a measurement (temp invalid)');
    expect(again).not.toMatch(R25_VALUE);
  });

  it('"temp-implausible" from the hourly rollups (no raw rows, so no TEMP_INVALID row is ever written): no R25', async () => {
    const dev = 'loaded000014';
    const at = NOW - 6 * H;
    const t2 = at + 1941;
    const { vid } = await addVehicle(dev, corollaAt(at));
    const h = Math.floor(t2 / 3600) * 3600;
    await DB.insertRollups(dev, [h - 3600, h].map((hour_s) => ({
      hour_s, v_min: 12.5, v_max: 12.6, v_avg: 12.55, a_min: -0.5, a_max: -0.3, a_avg: -0.4, temp_avg: 20, soc_avg: null, n: 60,
    })));
    const text = await crankText(dev, 2, vid);
    expect(text).toContain('averaged over the hour before it and the hour it was in (20.0 °C), so it is treated as a spurious read');
    expect(text).not.toMatch(R25_VALUE);
    expect(text).toContain('Resistance at 25 °C not at a temperature treated as a spurious read');
    expect((await DB.listAnnotations(dev)).filter((a) => a.kind === 'TEMP_INVALID')).toHaveLength(0);
  });

  it('"dq-temperature" (a TEMP_INVALID window over the start): no R25', async () => {
    const dev = 'loaded000015';
    const at = NOW - 6 * H;
    const t2 = at + 1941;
    const { vid } = await addVehicle(dev, corollaAt(at));
    await DB.upsertAnnotation(ann(dev, 'TEMP_INVALID', t2 - 60, t2 + 60));
    const text = await crankText(dev, 2, vid);
    expect(text).toContain('Not a health measurement: The monitor\'s temperature at this crank is not a measurement (temp invalid)');
    expect(text).not.toMatch(R25_VALUE);
    expect(text).toContain('Resistance at 25 °C not at a temperature that is not a measurement here');
  });

  it('"temp-frozen" (the log holds 44.31 °C for three hours, through a drive): no R25', async () => {
    const dev = 'loaded000016';
    const at = NOW - 6 * H;
    const t2 = at + 1941;
    const { vid } = await addVehicle(dev, corollaAt(at));
    // One row a minute from 3 h before #2 to 15 min after, all at #2's 44.31 °C; 30 min of it at a charging 14.2 V.
    const rows = [];
    for (let s = t2 - 3 * H; s <= t2 + 900; s += 60) {
      const driving = s >= t2 - 2 * H && s < t2 - 1.5 * H;
      rows.push({ epochS: s, volts: driving ? 14.2 : 12.6, amps: driving ? 10 : -0.4, tempC: 44.31, soc: null });
    }
    await DB.insertSamples(dev, rows);
    const text = await crankText(dev, 2, vid);
    expect(text).toContain('Not a health measurement: The monitor\'s temperature reading was stuck at this crank\'s value for hours');
    expect(text).not.toMatch(R25_VALUE);
    expect(text).toContain('Resistance at 25 °C not at a stuck temperature');
  });
});

/*
 * PR #118 ship-gate review, finding 118-2: the Corolla's health card had "no health figure yet" and no reason once its
 * provisional figure went (both starts 'loaded-no-anchor'). One short line now says why, under the dial.
 */
describe('review 118-2: the health card explains itself', () => {
  it('the Corolla, both starts refused "loaded-no-anchor": "2 starts, neither graded yet: ..." under the dial', async () => {
    const dev = 'loaded000021';
    const at = NOW - 6 * H;
    const cs = [COROLLA_1(at), COROLLA_2(at)];
    const { vid } = await addVehicle(dev, cs);
    // The store's figure for these two starts: none, neither usable, no provisional figure.
    const soh = computeSoh({
      cranks: withStartGaps(cs, cs).reverse(), ratedCca: 680, chemistry: Chemistry.Flooded, baselineResistance: null,
      installedAt: null, restedOcv: [], now: NOW,
    });
    expect([soh.cranksSeen, soh.cranksUsable]).toEqual([2, 0]);
    const s = fixtureStore.getState().fleet[0];
    fixtureStore.setState({ fleet: [{ ...s, soh, sohProvisional: null }] });
    setParams({ id: vid });
    const V = require('../src/app/vehicle/[id]').default;
    const r = await mount(<V />);
    const why = r.root.findAll((n) => n.props && n.props.testID === 'gauge-health-why');
    expect(why.length).toBeGreaterThan(0);
    // E46 P1a (A.9 rows 13-14): under the dial, the Glance form; the sentence itself, verbatim, in "How sure is this?".
    expect(textOf(why[0].props.children)).toBe('2 engine starts so far; none could be measured yet');
    const text = flat(r);
    expect(text).toContain('No health reading yet');
    const toggle = r.root.findAll((n) => n.props?.testID === 'vehicle-gauge-details-toggle' && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null)[0];
    if (!toggle.props.accessibilityState.expanded) await act(async () => { toggle.props.onPress(); });
    const detail = r.root.findAll((n) => n.props && n.props.testID === 'gauge-health-why-detail');
    expect(detail.length).toBeGreaterThan(0);
    expect(textOf(detail[0].props.children)).toBe('2 starts, neither graded yet: loaded start with no rested reading for its charge.');
    expect(text).not.toMatch(/will grade/);
  });

  it('the same starts with a provisional figure shown: no such line (the provisional figure gives its own reason)', async () => {
    const dev = 'loaded000022';
    const at = NOW - 6 * H;
    const cs = [COROLLA_1(at), COROLLA_2(at)];
    const { vid } = await addVehicle(dev, cs);
    const soh = computeSoh({
      cranks: withStartGaps(cs, cs).reverse(), ratedCca: 680, chemistry: Chemistry.Flooded, baselineResistance: null,
      installedAt: null, restedOcv: [], now: NOW,
    });
    const s = fixtureStore.getState().fleet[0];
    fixtureStore.setState({ fleet: [{ ...s, soh, sohProvisional: { soh: 0.8, estimatedCca: 500, reason: 'r', lo: null, hi: null, source: 'soft', q: null, n: 1, seqs: [2] } }] });
    setParams({ id: vid });
    const V = require('../src/app/vehicle/[id]').default;
    const r = await mount(<V />);
    expect(r.root.findAll((n) => n.props && n.props.testID === 'gauge-health-why')).toHaveLength(0);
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
    // E46 QA defect 16: the mark is explained once, over the list, in plain words.
    expect(text).toContain('"Loaded start": a load was already drawing current when the starter engaged, so the resistance is taken from the change in current.');
    // #3: REST_UNCERTAIN 30 s after #2, a re-crank: no R.
    expect(text).toMatch(/rest uncertain/);
  });
});
