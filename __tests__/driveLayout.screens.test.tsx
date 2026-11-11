/**
 * E37 (Chris, 2026-11-11): the drive screen like the car screen (E25) and the Trips tab (E30) - "update this trip
 * screen ... like we have been with the rest of the stuff. The map should ... be just as detailed as it was before,
 * but improve this screen." What this pins:
 *   - collapsed: when, which car, how long, the direction in words in its colour, and the map with every fix. No
 *     amp-hour figure is on the simple view, so none is shown without its band; the caveat is named in a line and
 *     said in full on a tap. The refusal for a drive in a window excluded for current and the implausible-readings
 *     count stay on the simple view;
 *   - every other card is a closed drop-down with its own testID, and a closed row still says the bad news (a partly
 *     recorded start, the alternator caution) in its colour;
 *   - the net figure under "Charge in and out" takes the words' colour, beside its band;
 *   - opening or closing a drop-down does not redraw the map.
 * The collapsed default is asserted here on purpose: every other screen test reads the drive with everything open
 * (test-utils/vehicleDisclosures.ts), where a "not on screen" assertion would pass because nothing rendered.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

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
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  getBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
}));
// The map as host elements whose props a test can read; MapView counts its renders.
jest.mock('react-native-maps', () => {
  const R = require('react');
  const renders = { n: 0 };
  const MapView = ({ children }: any) => { renders.n += 1; return R.createElement('MapView', null, children); };
  return {
    __esModule: true, __renders: renders, default: MapView,
    Polyline: (p: any) => R.createElement('Polyline', { coordinates: p.coordinates, strokeColor: p.strokeColor }),
    Marker: (p: any) => R.createElement('Marker', { title: p.title, pinColor: p.pinColor }),
    PROVIDER_DEFAULT: null,
  };
});
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import { FIX, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures, vehicleToggle } from '../test-utils/vehicleDisclosures';
import { lightTheme } from '../src/ui/theme';
import type { CrankEvent } from '../src/device/contract';

const NOW = Math.floor(Date.now() / 1000);
const H = 3600;
type Row = { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null };
/** A working sensor: one LSB of movement every 10 minutes (a flat value for 3 h is a stuck one under B1.6). */
const working = (base: number, s: number) => base + (Math.floor(s / 600) % 2) * 0.0625;

const tGained = NOW - 3 * 86400;
const tLow = NOW - 2.5 * 86400;
const tExcluded = NOW - 2 * 86400;
const tPartial = NOW - 1.5 * 86400;
/** The gained drive's fixes: one every 10 s along a line, 121 of them. */
const FIXES = Array.from({ length: 121 }, (_, i) => ({ epochS: tGained + 10 * i, lat: 32.9 + i * 0.0004, lng: -96.7 + i * 0.0002 }));

/** A partly recorded start (the 15:50 record on 1c8f5733cfae, partlyRecorded.screens' PARTIAL_13). */
const PARTIAL_13 = (at: number): CrankEvent => ({
  seq: 13, uptimeMs: 134894, epochS: at,
  vRest: 11.444347, vMin: 11.38, iPeak: -146, durationMs: 588, rInt: 0.005179, ccaEst: 819, tempC: 29.19,
  sampleCount: 2297, flags: 0xd44e, bucketMs: 0.256, prePoints: 336, vMax: 13.488577, iMax: 63.019615,
  iAtVmin: -146, tVminMs: -76, tIpeakMs: -76, tRecoverMs: 60, tCatchMs: 91,
});

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
/** One host Text's whole string, nested Text included. */
const hostText = (n: ReactTestInstance): string => n.children.map((c) => (typeof c === 'string' ? c : hostText(c))).join('');

async function settle() {
  for (let i = 0; i < 10; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

let tree: ReactTestRenderer | null = null;
async function mount(startedAt: number): Promise<ReactTestRenderer> {
  require('expo-router').__params.current = { id: encodeURIComponent(`${FIX.deviceId}:${startedAt}`) };
  const D = require('../src/app/trip/[id]').default;
  await act(async () => { tree = TestRenderer.create(<D />); });
  await settle();
  return tree!;
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');
/** The SectionRow's summary line: the second host Text under its Pressable. */
const summaryOf = (r: ReactTestRenderer, id: string) => {
  const texts = vehicleToggle(r, id).findAll((n) => (n.type as unknown) === 'Text');
  return { text: hostText(texts[1]), color: StyleSheet.flatten(texts[1].props.style).color as string };
};
const polylines = (r: ReactTestRenderer) => r.root.findAll((n) => (n.type as unknown) === 'Polyline');

const DROP_DOWNS = ['trip-charge-toggle', 'trip-started-toggle', 'trip-current-toggle', 'trip-ended-toggle', 'trip-electrical-toggle', 'trip-starts-toggle'];

beforeAll(async () => {
  require('../src/app/trip/[id]');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
  const rows: Row[] = [];
  const park = (from: number, mins: number) => {
    for (let s = 60; s <= mins * 60; s += 60) rows.push({ epochS: from + s, volts: 12.62, amps: -0.2, tempC: working(25, s), soc: null });
  };
  // Gained: 20 min at 18 A with two minutes drawing 5 A in the middle (a red run on the map), and one row at the
  // +1,250 A rail (refused, counted: "1 implausible reading excluded").
  for (let s = 0; s <= 20 * 60; s += 10) {
    rows.push({ epochS: tGained + s, volts: 14.1, amps: s === 900 ? 1250 : s >= 600 && s < 720 ? -5 : 18, tempC: working(25, s), soc: null });
  }
  park(tGained + 20 * 60, 60);
  // Alternator low: 13.3 V at a mean +0.3 A, inside this unzeroed board's band (screensSecondary's B4.4 case).
  for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: tLow + s, volts: 13.3, amps: 0.3, tempC: working(20, s), soc: null });
  park(tLow + 20 * 60, 120);
  // Excluded: a good charge, inside a ground-test window.
  for (let s = 0; s <= 10 * 60; s += 10) rows.push({ epochS: tExcluded + s, volts: 14.1, amps: 15, tempC: working(25, s), soc: null });
  park(tExcluded + 10 * 60, 60);
  // Started by a partly recorded start.
  for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: tPartial + s, volts: 14.1, amps: 18, tempC: working(29, s), soc: null });
  park(tPartial + 20 * 60, 60);
  await DB.insertSamples(FIX.deviceId, rows as any);
  for (const f of FIXES) await DB.recordLocation(FIX.deviceId, f);
  await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [PARTIAL_13(tPartial - 8)]);
  const { annotationId } = require('../src/domain/dataQuality');
  await DB.upsertAnnotation({
    id: annotationId(FIX.deviceId, 'GROUND_TEST', tExcluded - 60), device_id: FIX.deviceId, kind: 'GROUND_TEST',
    from_s: tExcluded - 60, to_s: tExcluded + 15 * 60, source: 'owner', detector: null, detector_version: null,
    params: null, note: 'E37 test', retracted_at: null, created_at: NOW, updated_at: NOW,
  } as any);
}, 180_000);

beforeEach(() => { resetFixture(); });

afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
});

afterAll(() => { jest.useRealTimers(); });

describe('E37: the drive screen, collapsed', () => {
  it('when, which car, how long and the direction in words - and no amp-hour figure, so none without its band', async () => {
    const r = await mount(tGained);
    const text = flat(r);
    expect(text).toContain(`${FIX.vehicleName} · 20 min`);
    const pill = r.root.findAll((n) => n.props?.label === 'Battery gained charge' && typeof n.props?.color === 'string');
    expect(pill.map((p) => p.props.color)).toEqual([lightTheme.good]);
    expect(text).toContain('The alternator replaced more than the drive used, which is what a healthy charging system does.');
    expect(text).toContain('1 implausible reading excluded');
    // The figures are under "Charge in and out": no net, no band, no amp-hours here.
    expect(text).not.toContain('Net charge');
    expect(text).not.toMatch(/\d Ah/);
    expect(text).not.toContain('±');
    // The caveat is named, and said in full only on a tap.
    expect(text).toContain('Amp-hours are approximate');
    expect(text).not.toContain('either way');
    const caveat = vehicleToggle(r, 'trip-caveat-toggle');
    expect(caveat.props.accessibilityState.expanded).toBe(false);
    await act(async () => { caveat.props.onPress(); });
    expect(flat(r)).toMatch(/This monitor's current channel has never been zeroed.*either way/);
  });

  it('the map is on the simple view with every fix of the drive, in its colour runs, and its pins', async () => {
    const r = await mount(tGained);
    const lines = polylines(r);
    // Two colours: charging green, then the two minutes drawing red, then green again.
    expect(lines.map((l) => l.props.strokeColor)).toEqual([lightTheme.good, lightTheme.bad, lightTheme.good]);
    // Consecutive runs share their joining fix, so every fix is drawn, in order, none dropped.
    const drawn = lines.flatMap((l, i) => (i ? l.props.coordinates.slice(1) : l.props.coordinates));
    expect(drawn).toEqual(FIXES.map((f) => ({ latitude: f.lat, longitude: f.lng })));
    expect(r.root.findAll((n) => (n.type as unknown) === 'Marker').map((m) => m.props.title)).toEqual([
      expect.stringMatching(/^Start · /), expect.stringMatching(/^Parked · /)]);
    expect(flat(r)).toMatch(/121 location fixes · about [\d.]+ mi travelled\./);
  });

  it('every other card is a closed drop-down that says what is under it', async () => {
    const r = await mount(tGained);
    for (const id of DROP_DOWNS) expect([id, vehicleToggle(r, id)?.props.accessibilityState.expanded]).toEqual([id, false]);
    for (const id of ['trip-charge', 'trip-started', 'trip-current', 'trip-ended', 'trip-electrical', 'trip-starts']) {
      expect([id, r.root.findAll((n) => n.props?.testID === id).length]).toEqual([id, 0]);
    }
    const text = flat(r);
    expect(text).not.toContain('readings. Green is charge going in');
    expect(text).not.toContain('terminal voltage (not rested)');
    expect(summaryOf(r, 'trip-charge-toggle').text).toBe('Net, put in and taken out, each with its band');
    expect(summaryOf(r, 'trip-current-toggle').text).toMatch(/^\d+ readings$/);
    expect(summaryOf(r, 'trip-ended-toggle').text).toMatch(/^Engine off /);
    expect(summaryOf(r, 'trip-electrical-toggle')).toEqual({ text: 'Alternator, average 14.10 V', color: lightTheme.textDim });
    expect(summaryOf(r, 'trip-starts-toggle').text).toBe('No crank was recorded for this drive');
  });

  it('a closed row still says the bad news: the alternator caution, in its colour', async () => {
    const r = await mount(tLow);
    expect(summaryOf(r, 'trip-electrical-toggle')).toEqual({ text: expect.stringMatching(/^The alternator averaged below 13\.\d\d V$/), color: lightTheme.watch });
    expect(flat(r)).not.toContain('That is low for a running engine');
  });

  it('a closed row still says the bad news: a partly recorded start, in the pill\'s colour', async () => {
    const r = await mount(tPartial);
    expect(summaryOf(r, 'trip-started-toggle')).toEqual({ text: 'crank #13, partly recorded - no dip measured', color: lightTheme.watch });
    expect(summaryOf(r, 'trip-starts-toggle')).toEqual({ text: '1 of 1 partly recorded', color: lightTheme.watch });
    expect(flat(r)).toContain('1 start');
    expect(flat(r)).not.toContain('dipped to 11.38');
  });

  it('a drive in an excluded window shows its refusal in full on the simple view, and no direction in words', async () => {
    const r = await mount(tExcluded);
    const text = flat(r);
    expect(text).toContain('This drive falls in a window excluded for current (ground test): its amps and amp-hours come from a different measurement setup and are not comparable with other drives.');
    expect(text).toContain('No direction is read off this drive: its current was measured under a different setup.');
    expect(r.root.findAll((n) => typeof n.props?.label === 'string' && /charge|gain or loss|judged/.test(n.props.label))).toHaveLength(0);
  });
});

describe('E37: the drive screen, opened', () => {
  it('every figure is back beside its band, the net in the words\' colour', async () => {
    const r = await mount(tGained);
    await openVehicleDisclosures(r);
    await settle();
    const text = flat(r);
    expect(text).toMatch(/Net charge \+\d+\.\d Ah ± \d+\.\d\d Ah Put in \d+\.\d Ah ± \d+\.\d\d Ah Taken out \d+\.\d Ah ± \d+\.\d\d Ah/);
    expect(text).toContain('1 implausible reading excluded: the current guard refused it, so its current is not in these figures.');
    expect(text).toContain('readings. Green is charge going in, red is current being drawn.');
    expect(text).toContain('At the stop: terminal voltage (not rested)');
    expect(text).toMatch(/Peak charge current 18 A ± \d+\.\d\d A/);
    const charge = r.root.findAll((n) => n.props?.testID === 'trip-charge' && (n.type as unknown) === 'View')[0];
    const net = charge.findAll((n) => (n.type as unknown) === 'Text' && /^\+\d+\.\d$/.test(hostText(n)))[0];
    expect(StyleSheet.flatten(net.props.style).color).toBe(lightTheme.good);
  });

  it('opening and closing a drop-down does not redraw the map', async () => {
    const renders = require('react-native-maps').__renders as { n: number };
    const r = await mount(tGained);
    const before = renders.n;
    expect(before).toBeGreaterThan(0);
    for (const id of DROP_DOWNS) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { vehicleToggle(r, id).props.onPress(); });
    }
    await act(async () => { vehicleToggle(r, 'trip-current-toggle').props.onPress(); });
    expect(renders.n).toBe(before);
  });
});
