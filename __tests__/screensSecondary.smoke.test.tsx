/**
 * The secondary screens plan B4.2 changed, actually rendered: crank, history,
 * rest, rests, trip and the trips tab. One render per new UI state, asserting
 * the sentences whose presence or absence IS the change:
 *
 *   - crank: R with its tier and the kept "± 5 %" (D49); the CCA as a range
 *     (PRE-4), only from a start the health gate admits; no ccaFactor line;
 *     the lagged board temperature side by side, labelled an unvalidated
 *     estimate (TEM-9, D50); the gate's refusal reason;
 *     a start inside a window that excludes crank resistance (the ground test,
 *     a boot burst) names the window and shows no R, R tier or CCA, whatever
 *     the gate's first refusal is (D20, D40; review round 4); the export button
 *     passes the crank's device to exportCrank;
 *   - history: the resistance chart is R25 at 25 °C from admitted starts only,
 *     with whiskers, rested starts marked and the 0.29 capture change named;
 *     a list row inside a ground-test window prints no R and names the window;
 *     a CURRENT_CLIPPED start has no R on either screen (as the archive); when
 *     the data-quality marks cannot be read, both screens withhold R, its tier,
 *     the CCA and the chart and say so (fail closed, review round 5);
 *   - rests and rest: the reading's own tier pill in place of "Settled" and
 *     "Rested 4 h+ - may read high", "N h after engine stop", no percentage
 *     where the qualifier withholds one, the 6-hour projection row wired;
 *   - trip: no parked draw (E52), terminal
 *     voltages labelled "not rested", every amp-hour and the peak current with
 *     its band, no direction read off a net whose band spans zero, the
 *     implausible readings counted, the zeroed board's drift caveat; the
 *     alternator caution judges the mean current with its offset band (B4.4)
 *     and prints that band; the start rows print no stuck temperature;
 *   - trips: each drive's net with its band, the implausible readings, the
 *     board's own caveat.
 *
 * Like screens.smoke.test.tsx this is a smoke test, not a substitute for
 * opening the screens: the router, the radio and the cloud are mocked.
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

import * as DB from '../src/db';
import { LAG_TEMP_CAPTION, LAG_TEMP_LABEL } from '../src/domain/batteryTemp';
import { qualify } from '../src/domain/qualifier';
import { FIX, fixtureStore, patchFixtureDevice, resetFixture, seedDatabase, FIXTURE_CRANKS } from '../test-utils/storeFixture';
import { fakeConfig, fakeRawState } from '../test-utils/fakeTransport';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';
import { restTierPill } from '../src/ui/restTier';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}

async function settle() {
  for (let i = 0; i < 10; i++) {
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
  '../src/app/crank/[id]', '../src/app/history/[id]', '../src/app/rests/[id]', '../src/app/rest/[id]',
  '../src/app/trip/[id]', '../src/app/(tabs)/trips',
];

const NOW = Math.floor(Date.now() / 1000);
const H = 3600;
type Row = { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null };
/** A working sensor: one LSB of movement every 10 minutes (a flat value for 3 h is a stuck one under B1.6). */
const working = (base: number, s: number) => base + (Math.floor(s / 600) % 2) * 0.0625;
const crank = (seq: number, epochS: number, over: Record<string, unknown> = {}) => ({ ...FIXTURE_CRANKS[1], seq, epochS, ...over });

beforeAll(async () => {
  for (const m of ROUTES) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);

beforeEach(() => { resetFixture(); setParams({}); });

afterEach(async () => {
  await unmountAll();
  jest.clearAllTimers();
});

afterAll(() => { jest.useRealTimers(); });

/* ------------------------------------------------------------------ crank */

describe('crank/[id] (PRE-4, TEM-9, D49)', () => {
  const Crank = () => require('../src/app/crank/[id]').default;

  it('an admitted start: R with its tier and the kept ± 5 %, the CCA as a range, no ccaFactor line, the lagged temperature side by side', async () => {
    setParams({ id: `${FIX.deviceId}:2` });
    fixtureStore.setState({ transport: null });
    const C = Crank();
    const text = await render(<C />);
    expect(text).toMatch(/R = ΔV ÷? ?\/? ?.*= \d\.\d\d ± \d\.\d\d mΩ/);
    // Chris, 2026-10-22: the crank screens take the shunt at face value - the caveat is hidden (crankShown.SHOW_SHUNT_CAVEAT); the tier itself is unchanged.
    expect(text).not.toContain('shunt value has not been checked');
    expect(text).toContain('Back-to-back starts repeat to about 1.2 % and conditions move a start about 2.4 %.');
    // RE-PINNED (B4.2 review): the point is CCA_DERATE = 0.42, not the middle of 0.35-0.50 (0.425), so it says so.
    expect(text).toMatch(/\d+–\d+ CCA \(≈ \d+ CCA at the 0\.42 rule-of-thumb derate\)/);
    expect(text).not.toContain('middle of the range');
    // B4.2 review round 2: the range spans R's own range as well as the derate's, and carries R's tier.
    // RE-PINNED (review round 3): this start is at 18.0 °C, below the CDR curve's checked 21 °C, so the range also
    // carries the cold-curve width u and is capped Rough (history.crankCcaShown) - a tightening: wider, lower tier.
    expect(text).toMatch(/\d+–\d+ CCA \(≈ \d+ CCA at the 0\.42 rule-of-thumb derate\) - Rough, as below 21 °C the cold curve was never checked against data/);
    expect(text).not.toContain('Estimated, as R is');
    expect(text).toContain('Below 21 °C that curve was never checked against data, so the range also carries its width');
    {
      // The shown edges are crankCcaShown's, rounded outward to 5, and wider than R's range alone.
      const { crankRTerms, impliedCcaRange } = require('../src/domain/bands');
      const { resistanceAt25C_Cdr } = require('../src/domain/estimation');
      const { crankCcaShown } = require('../src/domain/history');
      const rOhm = 2.72 / 540;
      const b = crankRTerms(rOhm * 1000);
      const rq = qualify('r_mohm', rOhm * 1000, b.terms, b.caps);
      const r25 = resistanceAt25C_Cdr(rOhm, 18);
      const s = crankCcaShown({ rOhm, r25Ohm: r25, tempC: 18, rQ: rq })!;
      expect(text).toContain(`${Math.floor(s.lo / 5) * 5}–${Math.ceil(s.hi / 5) * 5} CCA`);
      expect(s.lo).toBeLessThan(impliedCcaRange(r25 * (rq.hi! / (rOhm * 1000))).lo);
      expect(s.hi).toBeGreaterThan(impliedCcaRange(r25 * (rq.lo! / (rOhm * 1000))).hi);
    }
    expect(text).toContain("from the rule-of-thumb derate of 0.35 to 0.50 across the resistance's own range");
    expect(text).toContain('Board temperature 18.0 °C (engine-bay air at the monitor)');
    expect(text).not.toMatch(/easier than the -18 °C|% easier/);
    expect(text).toContain(LAG_TEMP_LABEL);
    expect(text).toContain('not computed: no logged temperature before this start');
    expect(text).toContain(LAG_TEMP_CAPTION);
    expect(text).not.toContain('Not a health measurement');
  });

  it('a start with no temperature: the refusal reason, and no CCA', async () => {
    setParams({ id: `${FIX.deviceId}:3` });
    fixtureStore.setState({ transport: null });
    const C = Crank();
    const text = await render(<C />);
    expect(text).toContain('Not a health measurement: No temperature was recorded with this crank');
    expect(text).toContain('The health figure leaves this start out.');
    expect(text).toContain('not without a temperature');
    expect(text).not.toMatch(/\d+–\d+ CCA/);
  });

  it('a start below the charge gate: its refusal reason, and the CCA withheld from a refused start', async () => {
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [crank(70, NOW - 5 * 86400, { vRest: 12.15, tempC: 25 })] as any);
    setParams({ id: `${FIX.deviceId}:70` });
    fixtureStore.setState({ transport: null });
    const C = Crank();
    const text = await render(<C />);
    expect(text).toMatch(/Not a health measurement: This crank was taken at about \d+% charge, below the 70%/);
    expect(text).toContain('not from a start the health figure refuses');
    expect(text).not.toMatch(/\d+–\d+ CCA/);
  });

  // B4.2 review round 4 (D20, D40): a start inside a window that excludes crank resistance. 733a #85-94 are real
  // starts inside the provisional 10-18 GROUND_TEST window AND a TEMP_FROZEN run; the gate's first refusal there is
  // the temperature, so before this fix the screen showed "R = ... = 5.04 ± 0.25 mΩ", "Estimated: the shunt value..."
  // and only the frozen-temperature refusal, with no word of the ground test.
  const dqAnn = (kind: string, fromS: number, toS: number) => {
    const { annotationId } = require('../src/domain/dataQuality');
    return {
      id: annotationId(FIX.deviceId, kind, fromS), device_id: FIX.deviceId, kind, from_s: fromS, to_s: toS,
      source: 'owner', detector: null, detector_version: null, params: null, note: 'B4.2 round 4 test', retracted_at: null,
      created_at: NOW, updated_at: NOW,
    } as any;
  };
  const NOT_COMPARABLE = 'Not comparable: this start falls in a window excluded for crank resistance (ground test) - its current and voltage reference come from a different measurement setup.';

  it('a start in a ground-test window that is also a frozen-temperature run: the ground test named, no R, no R tier, no CCA (review round 4)', async () => {
    const e = NOW - 50 * 86400;
    const anns = [dqAnn('TEMP_FROZEN', e - 600, e + 600), dqAnn('GROUND_TEST', e - 600, e + 600)];
    for (const a of anns) await DB.upsertAnnotation(a);
    try {
      await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [crank(74, e, { tempC: 19.6 })] as any);
      setParams({ id: `${FIX.deviceId}:74` });
      fixtureStore.setState({ transport: null });
      const C = Crank();
      const text = await render(<C />);
      expect(text).toContain(NOT_COMPARABLE);
      expect(text).toContain('No resistance is taken from it, and the health figure leaves it out.');
      expect(text).toContain('· ground test window');
      expect(text).not.toContain('Estimated: the shunt value');
      expect(text).not.toContain('the ± 5 % stays until the shunt is checked');
      expect(text).not.toMatch(/= \d+\.\d\d ± \d+\.\d\d mΩ/);
      expect(text).not.toMatch(/\d+–\d+ CCA/);
      expect(text).toContain('not from a start whose resistance is excluded');
      // The temperature refusal still shows; it is no longer the only word on this start.
      expect(text).toContain('temperature stuck');
    } finally {
      for (const a of anns) await DB.retractAnnotation(a.id);
    }
  });

  it('a start in a ground-test window alone: the same sentence, and no "Estimated" tier beside it (review round 4)', async () => {
    const e = NOW - 52 * 86400;
    const anns = [dqAnn('GROUND_TEST', e - 600, e + 600)];
    for (const a of anns) await DB.upsertAnnotation(a);
    try {
      await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [crank(75, e, { tempC: 25 })] as any);
      setParams({ id: `${FIX.deviceId}:75` });
      fixtureStore.setState({ transport: null });
      const C = Crank();
      const text = await render(<C />);
      expect(text).toContain(NOT_COMPARABLE);
      expect(text).not.toContain('Estimated: the shunt value');
      expect(text).not.toMatch(/= \d+\.\d\d ± \d+\.\d\d mΩ/);
      expect(text).not.toMatch(/\d+–\d+ CCA/);
      expect(text).toContain('Board temperature 25.0 °C');
    } finally {
      for (const a of anns) await DB.retractAnnotation(a.id);
    }
  });

  it('a start in a boot burst: no R (a rail-type reason, not "measurement setup") and its temperature not printed (review round 4)', async () => {
    const e = NOW - 54 * 86400;
    const anns = [dqAnn('BOOT_BURST', e - 600, e + 600)];
    for (const a of anns) await DB.upsertAnnotation(a);
    try {
      await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [crank(76, e, { tempC: 25 })] as any);
      setParams({ id: `${FIX.deviceId}:76` });
      fixtureStore.setState({ transport: null });
      const C = Crank();
      const text = await render(<C />);
      expect(text).toContain('Not comparable: this start falls in a window excluded for crank resistance (minutes after a board fault restart) - its current reading there is not a measurement.');
      expect(text).not.toContain('Estimated: the shunt value');
      expect(text).not.toMatch(/= \d+\.\d\d ± \d+\.\d\d mΩ/);
      expect(text).toContain('temperature not a measurement');
      expect(text).toContain('not a measurement here (minutes after a board fault restart), so no correction');
      expect(text).not.toContain('Board temperature 25.0 °C');
    } finally {
      for (const a of anns) await DB.retractAnnotation(a.id);
    }
  });

  it('the export button hands exportCrank the crank\'s device, so its CSV blanks r_int in the same windows (B4.5 hand-off)', async () => {
    const e = NOW - 58 * 86400;
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [crank(78, e, { tempC: 25 })] as any);
    await DB.saveWaveform(FIX.deviceId, 78, [
      { tMs: -10, volts: 12.6, amps: -1 }, { tMs: 20, volts: 9.9, amps: -540 }, { tMs: 200, volts: 10.4, amps: -300 },
    ]);
    const ex = require('../src/lib/export');
    const spy = jest.spyOn(ex, 'exportCrank').mockResolvedValue(null);
    try {
      setParams({ id: `${FIX.deviceId}:78` });
      fixtureStore.setState({ transport: null });
      const C = Crank();
      await unmountAll();
      let tree: ReactTestRenderer | null = null;
      await act(async () => { tree = TestRenderer.create(<C />); });
      mounted.add(tree!);
      await settle();
      const btn = (tree as unknown as ReactTestRenderer).root.findAll((n: any) => n.props?.label === 'Share graph and data' && typeof n.props?.onPress === 'function')[0];
      expect(btn).toBeDefined();
      await act(async () => { await btn.props.onPress(); });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toMatchObject({ seq: 78 });
      expect(spy.mock.calls[0][3]).toBe(FIX.deviceId);
    } finally {
      spy.mockRestore();
    }
  });

  it('the data-quality marks cannot be read: no R, no R tier, no CCA, no board temperature, and it says so (review round 5, fail closed)', async () => {
    const th = require('../src/lib/tempHealth');
    const fail = jest.spyOn(th, 'markCrankContext').mockImplementation(async () => { throw new Error('B42fix5 test: no marks'); });
    try {
      setParams({ id: `${FIX.deviceId}:2` });   // the admitted fixture start: with marks it shows R, its tier and a CCA
      fixtureStore.setState({ transport: null });
      const C = Crank();
      const text = await render(<C />);
      const { MARKS_FAILED_TEXT } = require('../src/app/crank/[id]');
      expect(text).toContain(MARKS_FAILED_TEXT);
      expect(text).not.toMatch(/= \d+\.\d\d ± \d+\.\d\d mΩ/);
      expect(text).not.toContain('Estimated: the shunt value');
      expect(text).not.toMatch(/\d+–\d+ CCA/);
      expect(text).toContain("not while this start's data-quality marks are unread");
      expect(text).toContain('Board temperature not shown: the data-quality marks could not be read');
      expect(text).not.toContain('18.0 °C');
    } finally { fail.mockRestore(); }
  });

  it('a CURRENT_CLIPPED start: no R, no R tier, no CCA, as the archive blanks it (review round 5 note)', async () => {
    const { CFlag } = require('../src/device/contract');
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null },
      [crank(79, NOW - 40 * 86400, { tempC: 25, flags: FIXTURE_CRANKS[1].flags | CFlag.CURRENT_CLIPPED })] as any);
    setParams({ id: `${FIX.deviceId}:79` });
    fixtureStore.setState({ transport: null });
    const C = Crank();
    const text = await render(<C />);
    const { CLIPPED_R_TEXT } = require('../src/app/crank/[id]');
    expect(text).toContain(CLIPPED_R_TEXT);
    expect(text).not.toMatch(/= \d+\.\d\d ± \d+\.\d\d mΩ/);
    expect(text).not.toContain('Estimated: the shunt value');
    expect(text).not.toMatch(/\d+–\d+ CCA/);
    expect(text).toContain('not from a start whose current was clipped');
    expect(text).toContain('the resistance worked out from it would be an overestimate - so none is shown');
  });

  it('control after the retractions: the admitted fixture start still shows its R and the Estimated tier', async () => {
    setParams({ id: `${FIX.deviceId}:2` });
    fixtureStore.setState({ transport: null });
    const C = Crank();
    const text = await render(<C />);
    // Chris, 2026-10-22: the crank screens take the shunt at face value - the caveat is hidden (crankShown.SHOW_SHUNT_CAVEAT); the tier itself is unchanged.
    expect(text).not.toContain('shunt value has not been checked');
    expect(text).toMatch(/= \d\.\d\d ± \d\.\d\d mΩ/);
    expect(text).not.toContain('Not comparable');
    expect(text).not.toContain('window excluded for crank resistance');
  });

  it('with 8 h of log before it, the lagged estimate is a temperature, beside the board\'s own', async () => {
    const t = NOW - 4.5 * 86400;
    const rows: Row[] = [];
    for (let s = -8 * H; s < 0; s += 60) rows.push({ epochS: t + s, volts: 12.6, amps: -0.03, tempC: 30 + 3 * Math.sin(s / 7000) + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
    await DB.insertSamples(FIX.deviceId, rows as any);
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [crank(71, t, { tempC: 30 })] as any);
    setParams({ id: `${FIX.deviceId}:71` });
    fixtureStore.setState({ transport: null });
    const C = Crank();
    const text = await render(<C />);
    expect(text).toMatch(new RegExp(`${LAG_TEMP_LABEL.replace(/[()]/g, '\\$&')} \\d+\\.\\d °C`));
    expect(text).toContain('Board temperature 30.0 °C');
  });

  it('the lagged estimate\'s refusals, each in words: a log that stopped over half an hour before, and under 6 h of log', async () => {
    const tS = NOW - 4.2 * 86400;
    const stale: Row[] = [];
    for (let s = -8 * H; s < -H; s += 60) stale.push({ epochS: tS + s, volts: 12.6, amps: -0.03, tempC: 30 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
    const tH = NOW - 3.9 * 86400;
    const short: Row[] = [];
    for (let s = -2 * H; s < 0; s += 60) short.push({ epochS: tH + s, volts: 12.6, amps: -0.03, tempC: 30 + (Math.floor(s / 600) % 2) * 0.0625, soc: null });
    await DB.insertSamples(FIX.deviceId, [...stale, ...short] as any);
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [crank(72, tS, { tempC: 30 }), crank(73, tH, { tempC: 30 })] as any);
    fixtureStore.setState({ transport: null });
    setParams({ id: `${FIX.deviceId}:72` });
    const C = Crank();
    expect(await render(<C />)).toContain('not computed: no logged temperature in the half hour before this start');
    setParams({ id: `${FIX.deviceId}:73` });
    expect(await render(<C />)).toContain('not computed: less than 6 h of logged temperature before this start');
  });
});

/* ------------------------------------------------------------------ history */

describe('history/[id] (SOH-14)', () => {
  it('the resistance chart: R25 at 25 °C from admitted starts only, whiskers, rested marks, the capture change, the refused counted', async () => {
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null },
      [80, 81, 82, 83].map((seq, i) => crank(seq, NOW - (10 - i) * 86400, { tempC: 26 + i })) as any);
    setParams({ id: FIX.vehicleId });
    const Hs = require('../src/app/history/[id]').default;
    const text = await render(<Hs />);
    // E46 A.8.4: the chart card is "Internal resistance at 25 °C, mΩ" (was "Internal resistance over time (at 25 °C)").
    expect(text).toContain('Internal resistance at 25 °C, mΩ');
    expect(text).toContain('normalised to 25 °C on the CDR temperature curve');
    expect(text).toContain('twice the 1.2 % back-to-back repeatability plus the cold-curve width below 21 °C');
    // One capture segment here (the fixture board's firmware timeline knows no change): the update is named, no break.
    expect(text).toMatch(/[Ff]irmware 0\.29 (changed how starts are captured and )?moved readings about 5 %/);
    expect(text).toContain('Filled points (');
    expect(text).toMatch(/\d+ starts? (is|are) not plotted: the health figure refuses/);
    // E46 A.9 row 38b: the not-plotted line at Glance in plain words (the original, above, under About).
    expect(text).toMatch(/\d+ starts? (isn't|aren't) on the chart because (it|they) couldn't be measured cleanly\. Open one to see why\./);
    expect(text).not.toContain('normally a few percent');
  });

  it('a start in a ground-test window prints no R in the list and names the window (review round 4, D20)', async () => {
    // Crank #70 (5 days ago, the newest row; inserted by the charge-gate test above) is put inside a GROUND_TEST
    // window for this test only. The chart already leaves #70 out (the gate refuses it below the charge gate), so
    // the only R that can disappear is its list row's.
    const { annotationId } = require('../src/domain/dataQuality');
    const e = NOW - 5 * 86400;
    setParams({ id: FIX.vehicleId });
    const Hs = require('../src/app/history/[id]').default;
    const mOhm = (x: string) => (x.match(/\d+\.\d mΩ/g) ?? []).length;
    const before = await render(<Hs />);
    expect(before).not.toContain('ground test window');
    const a = {
      id: annotationId(FIX.deviceId, 'GROUND_TEST', e - 600), device_id: FIX.deviceId, kind: 'GROUND_TEST', from_s: e - 600, to_s: e + 600,
      source: 'owner', detector: null, detector_version: null, params: null, note: 'B4.2 round 4 test', retracted_at: null, created_at: NOW, updated_at: NOW,
    } as any;
    await DB.upsertAnnotation(a);
    try {
      const text = await render(<Hs />);
      expect(text.split('· ground test window').length - 1).toBe(1);
      expect(mOhm(text)).toBe(mOhm(before) - 1);
      // Control: the other rows still print theirs.
      expect(mOhm(text)).toBeGreaterThan(0);
    } finally {
      await DB.retractAnnotation(a.id);
    }
  });

  it('the data-quality marks cannot be read: no chart and no R on any row, and it says so (review round 5, fail closed)', async () => {
    setParams({ id: FIX.vehicleId });
    const Hs = require('../src/app/history/[id]').default;
    const mOhm = (x: string) => (x.match(/\d+\.\d mΩ/g) ?? []).length;
    const before = await render(<Hs />);
    expect(mOhm(before)).toBeGreaterThan(0);
    expect(before).toContain('Internal resistance at 25 °C, mΩ');
    const th = require('../src/lib/tempHealth');
    const fail = jest.spyOn(th, 'markCrankContext').mockImplementation(async () => { throw new Error('B42fix5 test: no marks'); });
    try {
      const text = await render(<Hs />);
      const { HISTORY_MARKS_FAILED_TEXT } = require('../src/app/history/[id]');
      expect(text).toContain(HISTORY_MARKS_FAILED_TEXT);
      expect(text).not.toContain('Internal resistance over time (at 25 °C)');
      expect(text).not.toContain('Internal resistance at 25 °C, mΩ');
      expect(mOhm(text)).toBe(0);
    } finally { fail.mockRestore(); }
  });

  it('a CURRENT_CLIPPED start prints no R in the list; an unclipped one beside it does (review round 5 note)', async () => {
    const { CFlag } = require('../src/device/contract');
    const base = { ...FIXTURE_CRANKS[1] };
    const listed = [
      { ...base, seq: 201, epochS: NOW - 2 * 86400, flags: base.flags | CFlag.CURRENT_CLIPPED },
      { ...base, seq: 202, epochS: NOW - 3 * 86400 },
    ];
    const spy = jest.spyOn(DB, 'listCranks').mockImplementation(async () => listed as any);
    try {
      setParams({ id: FIX.vehicleId });
      const Hs = require('../src/app/history/[id]').default;
      const text = await render(<Hs />);
      expect((text.match(/\d+\.\d mΩ/g) ?? []).length).toBe(1);
      expect((text.match(/dipped to /g) ?? []).length).toBe(2);
    } finally { spy.mockRestore(); }
  });

  it('a capture-revision change breaks the line and the caption says so (B4.2 review)', async () => {
    const rev = (n: number) => (FIXTURE_CRANKS[1].flags & ~0x0f00) | (n << 8);
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null },
      [84, 85, 86, 87].map((seq, i) => crank(seq, NOW - (9.5 - i * 0.5) * 86400, { tempC: 26, flags: rev(i < 2 ? 1 : 2) })) as any);
    setParams({ id: FIX.vehicleId });
    const Hs = require('../src/app/history/[id]').default;
    const text = await render(<Hs />);
    expect(text).toContain("The line breaks where the monitor's crank capture changed - firmware 0.29 moved readings about 5 % - so a step across a break is not the battery.");
    expect(text).not.toContain('Firmware 0.29 changed how starts are captured');
  });
});

/* ------------------------------------------------------------------ rests and rest */

describe('rests/[id] and rest/[id] (OCV-1, OCV-2 caller)', () => {
  /** A drive, then `hours` parked with a working sensor; the board's 10 s capture for 70 minutes, then a reading a minute. */
  async function seedRest(t0: number, hours: number, board: boolean): Promise<number> {
    const rows: Row[] = [];
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 18, tempC: 30, soc: null });
    const rest0 = t0 + 20 * 60 + 10;
    const v = (s: number) => 12.62 + 0.04 * Math.exp(-s / 900) - 0.002 * (s / 3600);
    for (let s = 0; s <= hours * 3600; s += s < 70 * 60 ? 10 : 60) {
      rows.push({ epochS: rest0 + s, volts: +v(s).toFixed(3), amps: -0.05, tempC: working(28, s), soc: null });
    }
    await DB.insertSamples(FIX.deviceId, rows as any);
    if (board) {
      const mean = (a: number, b: number) => { let n = 0, sum = 0; for (let s = a * 60; s < b * 60; s += 10) { sum += v(s); n++; } return sum / n; };
      const v0 = mean(5, 25), v1 = mean(25, 45), v2 = mean(45, 65);
      const ext = (v0 * v2 - v1 * v1) / (v0 - 2 * v1 + v2);
      await DB.recordEstimatorState(FIX.deviceId, fakeRawState({
        lastOcvEpoch: rest0 + 3900, lastOcvVolts: ext, lastOcvTempC: 28, lastOcvRestedS: 3900,
        ocvMethod: 1 as any, ocvV0: v0, ocvV1: v1, ocvV2: v2, ocvExtrapolated: ext, reboots: 7,
      }), rest0 + 3900 + 120);
    }
    return rest0;
  }
  let rest13 = 0;
  let rest5 = 0;
  beforeAll(async () => {
    rest13 = await seedRest(NOW - 20 * 86400, 13, true);
    rest5 = await seedRest(NOW - 18 * 86400, 5, false);
    await seedRest(NOW - 16 * 86400, 3, false);
    await seedRest(NOW - 14 * 86400, 11.5, false);
  });

  it('the list: each rest\'s own tier pill - never "Settled" or "Rested 4 h+" - and a percentage only where the qualifier gives one', async () => {
    setParams({ id: FIX.vehicleId });
    const L = require('../src/app/rests/[id]').default;
    const text = await render(<L />);
    expect(text).not.toMatch(/\bSettled\b/);
    expect(text).not.toContain('Rested 4 h+');
    // 13 h, uncalibrated, the unresolved beyond-12 h term: Rough (no settling cap at 12 h or more).
    expect(text).toMatch(/Rough(?! - still settling)/);
    // 5 h: the settling bound with the beyond-12 h term is wider than the Rough bar - and no figure in its place.
    expect(text).toContain('No charge figure - still settling');
    expect(text).not.toMatch(/— \(/);
    // 11.5 h: Rough, and still under 12 h after the stop.
    expect(text).toContain('Rough - still settling');
    // A 65-minute reading's row says how long after the stop it was ("N h after engine stop").
    expect(text).toMatch(/\d\.\d h after engine stop/);
  });

  it('the detail of a 13 h rest: the tier pill, the qualified charge with its range, "N h after engine stop", the projection row', async () => {
    setParams({ id: `${FIX.deviceId}:${rest13}` });
    const D = require('../src/app/rest/[id]').default;
    const text = await render(<D />);
    // RE-PINNED (review round 3, D2 / B1.5 displayText): the figure is the qualifier's own display - '≈' and,
    // Rough, the nearest 5 % - the same text the rests list shows. It was `Math.round(value)` with no '≈'.
    expect(text).toMatch(/Implies ≈\d*[05] % Rough, \d+–\d+% - /);
    expect(text).not.toMatch(/Implies \d/);
    const { loadRestsQualified } = require('../src/lib/restsData');
    const { findRest } = require('../src/domain/restReadings');
    const { restSocQ, restChargeText } = require('../src/ui/restTier');
    const q = await loadRestsQualified(FIX.deviceId, { chemistry: require('../src/device/contract').Chemistry.Flooded /* the fixture's */ });
    const r = findRest(q.rests, String(rest13), null);
    const bq = restSocQ(r.best);
    expect(bq.tier).toBe('rough');
    const shown = Math.round(bq.value / 5) * 5;
    expect(text).toContain(`Implies ≈${shown} % Rough`);
    // The negative: this rest's whole percent (93 from 92.54) is not a multiple of 5, and it is never shown.
    expect(Math.round(bq.value) % 5).not.toBe(0);
    expect(text).not.toContain(`${Math.round(bq.value)} %`);
    // And the list shows the same figure for the same reading.
    expect(restChargeText(r.best)).toBe(`≈${shown}%`);
    expect(text).toMatch(/Rough 13\.0 h after engine stop/);
    expect(text).toMatch(/1\.1 h after engine stop · /);
    // GONE by E58 (Chris, 2026-12-09: "remove ... the extra text that we don't need to see"; Luke: "Why is this here
    // again?"): the projection row lived in the "Resting voltage, two ways" panel, which is gone from this screen.
    expect(text).not.toContain('Resting voltage, two ways');
    expect(text).not.toContain('Projected 12-hour voltage');
  });

  it('when the temperature annotations cannot be read, every Best is refused - buildRests gets the fail-closed verdict (review round 3)', async () => {
    const { loadRestsQualified } = require('../src/lib/restsData');
    const { findRest } = require('../src/domain/restReadings');
    const flooded = require('../src/device/contract').Chemistry.Flooded;
    // Control: the 13 h rest's Best is a measured temperature.
    const ok = await loadRestsQualified(FIX.deviceId, { chemistry: flooded });
    expect(findRest(ok.rests, String(rest13), null).best.tempValid).toBe(true);
    const th = require('../src/lib/tempHealth');
    const fail = jest.spyOn(th, 'tempInvalidAtFor').mockRejectedValue(new Error('B42fix3 test: annotations unreadable'));
    try {
      const q = await loadRestsQualified(FIX.deviceId, { chemistry: flooded });
      const bests = q.rests.map((r: any) => r.best).filter(Boolean);
      expect(bests.length).toBeGreaterThan(0);
      for (const b of bests) expect(b.tempValid).toBe(false);
      expect(q.tempValidAt(NOW, 25)).toBe(false);
    } finally { fail.mockRestore(); }
  });

  it('the detail of a 5 h rest: no percentage, and why', async () => {
    setParams({ id: `${FIX.deviceId}:${rest5}` });
    const D = require('../src/app/rest/[id]').default;
    const text = await render(<D />);
    expect(text).toContain('No charge figure - still settling');
    expect(text).toContain('Implies — no charge figure yet - still settling (the range is wider than the Rough bar)');
    // No withheld figure printed in its place ("— (reason)") anywhere on the page.
    expect(text).not.toMatch(/— \(/);
    // GONE by E58: the 6-hour projection row (shown here with no value under 6 h) went with the two-ways panel.
    expect(text).not.toContain('Projected 12-hour voltage');
  });

  it('the pill labels for the states today\'s data cannot reach (synthetic qualifiers)', () => {
    const q = (tier: 'good' | 'estimated') => ({ quality: { socQ: { ...qualify('charge_pct', 80, [], []), tier, caps: [] }, voltsQ: qualify('rest_volts', 12.6, [], []), clockS: 90000 } });
    expect(restTierPill({ kind: 'direct', ...q('estimated') } as any)).toEqual({ label: 'Estimated', tone: 'good', filled: false });
    expect(restTierPill({ kind: 'direct', ...q('good') } as any)).toEqual({ label: 'Good', tone: 'good', filled: true });
  });
});

/* ------------------------------------------------------------------ trip and trips */

describe('trip/[id] and (tabs)/trips (TEM-5, SOC-8)', () => {
  const t0 = NOW - 7 * 86400 + 300;
  const stop = t0 + 20 * 60 + 60;
  const next = stop + 3 * H;
  const t2 = next + 2 * H;
  beforeAll(async () => {
    // A zeroed board (zero at 25 °C, a day before), so the drift caveat applies; the closed-park read below is there to pin that E52 shows no parked draw from it.
    await DB.recordDeviceCalibration(FIX.deviceId, fakeConfig({ zeroed: true, zeroTempC: 25, calibratedAt: t0 - 86400, shuntMicroOhm: 100 }) as any, t0 - 86400 + 60);
    const rows: Row[] = [];
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: s === 600 ? 1250 : 18, tempC: working(25, s), soc: null });
    for (let s = 60; s < 3 * H; s += 60) rows.push({ epochS: t0 + 20 * 60 + s, volts: s < 600 ? 12.9 : 12.62, amps: -0.2, tempC: working(25, s), soc: null });
    for (let s = 0; s <= 10 * 60; s += 10) rows.push({ epochS: next + s, volts: 14.1, amps: 15, tempC: working(25, s), soc: null });
    // A second drive whose net is a few milliamp-hours: inside its band.
    for (let s = 60; next + 10 * 60 + s < t2 - 30; s += 60) rows.push({ epochS: next + 10 * 60 + s, volts: 12.62, amps: -0.05, tempC: working(25, s), soc: null });
    for (let s = 0; s <= 3 * 60; s += 10) rows.push({ epochS: t2 + s, volts: 14.0, amps: 0.05, tempC: working(25, s), soc: null });
    for (let s = 60; s <= 30 * 60; s += 60) rows.push({ epochS: t2 + 3 * 60 + s, volts: 12.62, amps: -0.05, tempC: working(25, s), soc: null });
    await DB.insertSamples(FIX.deviceId, rows as any);
    // The board's closed-park read for the park after the first drive (net integral, 0.28+).
    await DB.recordEstimatorState(FIX.deviceId, fakeRawState({
      parkSeconds: 3 * H - 60, parkRestAs: -0.2 * (3 * H - 360), parkRestSeconds: 3 * H - 360, parkOpen: false, parkRestIsNet: true,
    }), next + 120);
  });

  it('a drive: no parked draw (E52) though the board read the park, terminal voltages not rested, bands, the implausible row, the drift caveat', async () => {
    patchFixtureDevice({ zeroed: 1 });
    setParams({ id: `${FIX.deviceId}:${t0}` });
    const D = require('../src/app/trip/[id]').default;
    const text = await render(<D />);
    // E52: a zeroed board with a closed-park read covering this park (the B3.4 code printed a judged "200 mA" draw here).
    expect(text).not.toMatch(/parked draw|draw not measured|park accumulator/i);
    // The only milliamps left are the drift caveat's offset band ("43 mA per °C", "50 mA either way"), not a draw.
    expect(text.match(/\d+ mA/g)).toEqual(['43 mA', '50 mA']);
    expect(text).toContain('At the stop: terminal voltage (not rested)');
    expect(text).toMatch(/min later: terminal voltage \(not rested\)/);
    expect(text).toContain('neither is a measurement of charge');
    expect(text).toMatch(/Net charge \+\d+\.\d\d Ah ± \d\.\d\d Ah/);
    expect(text).toMatch(/Put in \d+\.\d\d Ah ± \d\.\d\d Ah/);
    expect(text).toMatch(/Peak charge current \d+ A ± \d\.\d\d A/);
    expect(text).toContain('1 implausible reading excluded');
    expect(text).toContain('Zeroed at 25 °C; the current channel drifts about');
    expect(text).toContain('The alternator replaced more than the drive used');
  });

  it('a drive whose net sits inside its band reads no direction; one inside a ground-test window says it is not comparable', async () => {
    patchFixtureDevice({ zeroed: 1 });
    const { annotationId } = require('../src/domain/dataQuality');
    await DB.upsertAnnotation({
      id: annotationId(FIX.deviceId, 'GROUND_TEST', t2 - 60), device_id: FIX.deviceId, kind: 'GROUND_TEST', from_s: t2 - 60, to_s: t2 + 600,
      source: 'owner', detector: null, detector_version: null, params: null, note: 'test', retracted_at: null, created_at: NOW, updated_at: NOW,
    } as any);
    setParams({ id: `${FIX.deviceId}:${t2}` });
    const D = require('../src/app/trip/[id]').default;
    const text = await render(<D />);
    expect(text).toContain('This drive falls in a window excluded for current (ground test)');
    expect(text).toContain('so this drive cannot say whether the alternator put back more than it used');
    expect(text).not.toContain('The alternator replaced more than the drive used');
    expect(text).not.toContain('The drive took out more than the alternator put back');
  });

  it('the trips tab: each net with its band, the implausible readings, the board\'s own caveat', async () => {
    patchFixtureDevice({ zeroed: 1 });
    const T = require('../src/app/(tabs)/trips').default;
    const text = await render(<T />);
    expect(text).toMatch(/Net charge \+ ?\d+\.\d\d Ah ± \d\.\d\d Ah/);
    expect(text).toContain('1 odd reading left out');   // E46 A.9 row 37a (was "1 implausible reading excluded")
    expect(text).toContain('Zeroed at 25 °C; the current channel drifts about');
    expect(text).toContain('In a window excluded for current (ground test) - not comparable');
  });

  it('control: an unzeroed board gets the unzeroed caveat, from its own band at a valid temperature', async () => {
    const T = require('../src/app/(tabs)/trips').default;
    const text = await render(<T />);
    // RE-PINNED (B5.4, D11): this fixture's log ends about 6.7 days before now, so its newest valid reading is not
    // "the current temperature" - quoting it was the defect the Simulator check found (the Falcon's line cited 30 °C
    // from a log that ended on 10-01). The band is the invalid-temperature one and the sentence says the board
    // temperature is unknown. The valid-and-current control lives in uiFixesB54.screens.test.tsx (a fresh row quotes it).
    expect(text).toMatch(/never been zeroed, so amps and amp-hours can be out by up to \d+(\.\d+)? (mA|A) either way at an unknown board temperature/);
    expect(text).not.toMatch(/at the current temperature \(/);
    // The devices row says unzeroed: no drive is banded as zeroed, so the zeroed drift caveat is not printed either.
    expect(text).not.toContain('Zeroed at 25 °C');
  });

  it('a drive BEFORE the zero keeps the unzeroed band, precision and caveat; on the list each drive carries its own (B4.2 review, E47)', async () => {
    patchFixtureDevice({ zeroed: 1 });
    const early = t0 - 3 * 86400;   // the zero took effect at t0 - 86400 + 60
    const rows: Row[] = [];
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: early + s, volts: 14.1, amps: 18, tempC: working(25, s), soc: null });
    for (let s = 60; s < 2 * H; s += 60) rows.push({ epochS: early + 20 * 60 + s, volts: 12.62, amps: -0.2, tempC: working(25, s), soc: null });
    await DB.insertSamples(FIX.deviceId, rows as any);
    setParams({ id: `${FIX.deviceId}:${early}` });
    const D = require('../src/app/trip/[id]').default;
    const text = await render(<D />);
    expect(text).toContain('never been zeroed, so amps and amp-hours can be out by up to');
    expect(text).not.toContain('Zeroed at 25 °C');
    expect(text).toMatch(/Net charge \+\d+\.\d Ah ± \d\.\d\d Ah/);   // one decimal: measured unzeroed
    const T = require('../src/app/(tabs)/trips').default;
    const list = await render(<T />);
    // RE-PINNED by E47: the list-level card named which drives each caveat covered ("Drives on ...: ..."); each drive
    // now carries the caveat of the calibration it was measured under, under its own Details.
    expect(list).not.toContain('Amp-hours are approximate');
    expect(list).toMatch(/Net charge \+ ?\d+\.\d Ah ± \d\.\d\d Ah Alternator [\d.]+ V Starts \S+ About these numbers This monitor's current channel has never been zeroed/);
    expect(list).toMatch(/Net charge \+ ?\d+\.\d\d Ah ± \d\.\d\d Ah Alternator [\d.]+ V Starts \S+ About these numbers Zeroed at 25 °C; the current channel drifts about/);
    // The early drive's net is at one decimal (measured unzeroed); the zeroed drives' at two.
    expect(list).toMatch(/Net charge \+ ?\d+\.\d Ah/);
    expect(list).toMatch(/Net charge \+ ?\d+\.\d\d Ah/);
  });

  it('the verdict is never read off the bare sign of the net: the band comes in with the drive, never after it, and with no band there is no direction (review round 3)', async () => {
    patchFixtureDevice({ zeroed: 1 });
    setParams({ id: `${FIX.deviceId}:${t0}` });
    const D = require('../src/app/trip/[id]').default;
    // The route's location read held after the drive and its band are worked out. Review round 3 caught a frame
    // there with the drive on screen and no band, its verdict read off the bare sign of the net; the band was then
    // set before any await, and this asserted the verdict was ALREADY on screen while the read hung. The drive's view
    // is now committed in one update when its load has finished (trip/[id].tsx DriveView, the load-flash fix), so
    // that frame shows neither the drive nor any verdict - it is loading - and once the read returns, the band and
    // the verdict it gives arrive together.
    const realLocations = DB.listLocations;
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const hang = jest.spyOn(DB, 'listLocations').mockImplementation((async (...a: Parameters<typeof realLocations>) => {
      await held;
      return realLocations(...a);
    }) as any);
    try {
      const text = await render(<D />);
      expect(hang).toHaveBeenCalled();
      expect(text).toContain('Loading drive…');
      expect(text).not.toMatch(/Net charge/);
      expect(text).not.toContain('The alternator replaced more than the drive used');
      expect(text).not.toContain('The drive took out more than the alternator put back');
      const r = [...mounted][0];
      await act(async () => { release(); });
      await settle();
      // E37: the figures are under the drive's drop-downs, which only exist once the load is in.
      await openVehicleDisclosures(r);
      await settle();
      const loaded = textOf(r.toJSON()).replace(/\s+/g, ' ');
      expect(loaded).toMatch(/Net charge \+\d+\.\d\d Ah ± \d\.\d\d Ah/);
      expect(loaded).toContain('The alternator replaced more than the drive used');
    } finally { hang.mockRestore(); }
    // No band at all (tripBands fails): no direction, and the net is not coloured as one.
    const tb = require('../src/domain/tripBands');
    const fail = jest.spyOn(tb, 'tripBands').mockImplementation(() => { throw new Error('B42fix3 test: no band'); });
    try {
      const text = await render(<D />);
      expect(text).toContain('No direction is read off this drive until its band is worked out.');
      expect(text).not.toContain('The alternator replaced more than the drive used');
      expect(text).not.toContain('The drive took out more than the alternator put back');
      expect(text).not.toMatch(/Net charge [^A]*Ah ±/);
    } finally { fail.mockRestore(); }
  });

  it('a drive below the watch voltage at a mean +0.3 A: the caution shows when the current is judged with its band, not on the point rule (B4.4 hand-off)', async () => {
    // Unzeroed devices row: this fixture board's band is 0.77 A (its own caveat says so), so +0.3 A does not show charging.
    const low = t0 - 5 * 86400;
    const rows: Row[] = [];
    for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: low + s, volts: 13.3, amps: 0.3, tempC: working(20, s), soc: null });
    for (let s = 60; s < 2 * H; s += 60) rows.push({ epochS: low + 20 * 60 + s, volts: 12.62, amps: -0.05, tempC: working(20, s), soc: null });
    await DB.insertSamples(FIX.deviceId, rows as any);
    setParams({ id: `${FIX.deviceId}:${low}` });
    const D = require('../src/app/trip/[id]').default;
    const text = await render(<D />);
    expect(text).toMatch(/The alternator averaged below 13\.\d\d V/);
    expect(text).toMatch(/with the battery's mean current 0\.30 A ± 0\.\d\d A \(the current channel's offset band\) not clearly above 0\.2 A, so no charge into the battery can be shown\./);
    expect(text).not.toContain('taking no charge on average');
    // Control: with no band (tripBands fails) the point rule applies, and +0.3 A clears the drive, as before B4.4.
    const tb = require('../src/domain/tripBands');
    const fail = jest.spyOn(tb, 'tripBands').mockImplementation(() => { throw new Error('B42fix5 test: no band'); });
    try {
      const unbanded = await render(<D />);
      expect(unbanded).not.toContain('The alternator averaged below');
    } finally { fail.mockRestore(); }
  });

  it('the start rows print a temperature only when it is a measurement: "stuck" in a frozen run, "—" in a boot burst (review round 5 note)', async () => {
    const wd = t0 - 6 * 86400;
    const rows: Row[] = [];
    for (let s = 0; s <= 10 * 60; s += 10) rows.push({ epochS: wd + s, volts: 14.1, amps: 18, tempC: working(23, s), soc: null });
    for (let s = 60; s < 2 * H; s += 60) rows.push({ epochS: wd + 10 * 60 + s, volts: 12.62, amps: -0.05, tempC: working(23, s), soc: null });
    await DB.insertSamples(FIX.deviceId, rows as any);
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null },
      [crank(96, wd - 30, { tempC: 19.625 }), crank(97, wd + 300, { tempC: 41 }), crank(98, wd + 500, { tempC: 23 })] as any);
    const { annotationId } = require('../src/domain/dataQuality');
    const ann = (kind: string, fromS: number, toS: number) => ({
      id: annotationId(FIX.deviceId, kind, fromS), device_id: FIX.deviceId, kind, from_s: fromS, to_s: toS,
      source: 'owner', detector: null, detector_version: null, params: null, note: 'B4.2 round 5 test', retracted_at: null, created_at: NOW, updated_at: NOW,
    } as any);
    const anns = [ann('TEMP_FROZEN', wd - 90, wd - 10), ann('BOOT_BURST', wd + 290, wd + 310)];
    for (const a of anns) await DB.upsertAnnotation(a);
    try {
      setParams({ id: `${FIX.deviceId}:${wd}` });
      const D = require('../src/app/trip/[id]').default;
      const full = await render(<D />);
      expect(full).toContain('3 starts');
      // The start rows only (the board's caveat names the current temperature too).
      const text = full.slice(full.indexOf('3 starts'));
      expect(text).toContain('stuck');
      expect(text).not.toContain('20 °C');   // the stuck 19.625 °C, never printed as a reading
      expect(text).not.toContain('41 °C');   // inside the boot burst: not a measurement
      expect(text).toContain('23 °C');       // the control start: a working sensor's reading
      // The marks cannot be read: no start prints a temperature at all.
      const th = require('../src/lib/tempHealth');
      const fail = jest.spyOn(th, 'markFrozenTemps').mockImplementation(async () => { throw new Error('B42fix5 test: no marks'); });
      try {
        const failedFull = await render(<D />);
        expect(failedFull).toContain('3 starts');
        const failed = failedFull.slice(failedFull.indexOf('3 starts'));
        expect(failed).not.toMatch(/\d+ °C/);
        expect(failed).not.toContain('stuck');
      } finally { fail.mockRestore(); }
    } finally {
      for (const a of anns) await DB.retractAnnotation(a.id);
    }
  });

  // Last in this block: the annotation it adds stays in the database.
  it('a drive that clears its band but lies in a ground-test window reads no direction (B4.2 review round 2)', async () => {
    patchFixtureDevice({ zeroed: 1 });
    setParams({ id: `${FIX.deviceId}:${next}` });
    const D = require('../src/app/trip/[id]').default;
    // Control first: outside any window this drive (15 A for 10 min) clears its band and reads a direction.
    const before = await render(<D />);
    expect(before).toContain('The alternator replaced more than the drive used');
    const { annotationId } = require('../src/domain/dataQuality');
    await DB.upsertAnnotation({
      id: annotationId(FIX.deviceId, 'GROUND_TEST', next - 60), device_id: FIX.deviceId, kind: 'GROUND_TEST', from_s: next - 60, to_s: next + 900,
      source: 'owner', detector: null, detector_version: null, params: null, note: 'test', retracted_at: null, created_at: NOW, updated_at: NOW,
    } as any);
    const text = await render(<D />);
    expect(text).toContain('This drive falls in a window excluded for current (ground test)');
    expect(text).toContain('No direction is read off this drive: its current was measured under a different setup.');
    expect(text).not.toContain('The alternator replaced more than the drive used');
    expect(text).not.toContain('The drive took out more than the alternator put back');
  });
});

describe('ResistanceChart (SOH-14; B4.2 review round 2)', () => {
  it('drops a point whose whisker is not a finite number instead of drawing it with none (the most precise-looking point)', () => {
    const { ResistanceChart } = require('../src/ui/ResistanceChart');
    const { Circle } = require('react-native-svg');
    const pt = (t: number, whisker: number) => ({ t, v: 5, u: 0.1, segment: 'B', restClass: 'rested', whisker, breakBefore: false, rested: true });
    let tree: ReactTestRenderer;
    act(() => { tree = TestRenderer.create(<ResistanceChart points={[pt(1, 0.3), pt(2, Infinity), pt(3, 0.3), pt(4, NaN)]} width={300} />); });
    expect(tree!.root.findAll((n) => n.type === Circle).length).toBe(2);
    // Control: finite whiskers are all drawn.
    act(() => { tree!.update(<ResistanceChart points={[pt(1, 0.3), pt(2, 0.2), pt(3, 0.3)]} width={300} />); });
    expect(tree!.root.findAll((n) => n.type === Circle).length).toBe(3);
  });

  it('a dropped point that opened a new capture segment keeps its break on the next kept point (review round 3)', () => {
    const { ResistanceChart } = require('../src/ui/ResistanceChart');
    const { Path } = require('react-native-svg');
    const pt = (t: number, segment: string, whisker: number, breakBefore: boolean) => ({ t, v: 5, u: 0.1, segment, restClass: null, whisker, breakBefore, rested: false });
    let tree: ReactTestRenderer;
    // A | B(dropped, carried the break) B : the line must still move ('M'), not join ('L'), at the third point.
    act(() => { tree = TestRenderer.create(<ResistanceChart points={[pt(1, 'A', 0.3, false), pt(2, 'B', NaN, true), pt(3, 'B', 0.3, false)]} width={300} />); });
    const d = (tree!.root.findAll((n) => n.type === Path)[0].props.d as string);
    expect(d.match(/M /g)!.length).toBe(2);
    expect(d).not.toMatch(/ L /);
    // Control: one segment, nothing dropped - one move, the rest joined.
    act(() => { tree!.update(<ResistanceChart points={[pt(1, 'A', 0.3, false), pt(2, 'A', 0.3, false), pt(3, 'A', 0.3, false)]} width={300} />); });
    const d2 = (tree!.root.findAll((n) => n.type === Path)[0].props.d as string);
    expect(d2.match(/M /g)!.length).toBe(1);
    expect(d2.match(/L /g)!.length).toBe(2);
  });
});
