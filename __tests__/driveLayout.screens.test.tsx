/**
 * E37 (Chris, 2026-11-11): the drive screen like the car screen (E25) and the Trips tab (E30) - "update this trip
 * screen ... like we have been with the rest of the stuff. The map should ... be just as detailed as it was before,
 * but improve this screen" - and, on the first build, "Do just a clean summary up top, the map, and then below that
 * ... the grimy information." What this pins:
 *   - the summary: when, which car, three plain tiles (Distance, Duration, Starts) and one line in words in its
 *     colour, plus the alternator caution when the code raises it. No amp-hour figure, no band, no sentence and no
 *     caveat there; the implausible-readings count stays beside the words;
 *   - the map under it with every fix, and a legend for its colours;
 *   - Details: every other line under a closed drop-down with its own testID, and a closed row still says the bad
 *     news (an excluded window, a location setting, a partly recorded start, the alternator caution) in its colour;
 *   - the net figure under "Charge in and out" takes the words' colour, beside its band, with the sentence and the
 *     calibration caveat;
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
// The phone's location setting, per test (lib/permissions readLocation): Always unless a test says otherwise. E41: the
// requests are recorded, and a When-In-Use request on a phone never asked shows the prompt and grants.
jest.mock('expo-location', () => {
  const perm = { fg: 'granted', bg: 'granted' };
  return {
    __perm: perm,
    getForegroundPermissionsAsync: async () => ({ status: perm.fg, canAskAgain: perm.fg !== 'denied' }),
    getBackgroundPermissionsAsync: async () => ({ status: perm.bg }),
    requestForegroundPermissionsAsync: jest.fn(async () => {
      if (perm.fg === 'undetermined') perm.fg = 'granted';
      return { status: perm.fg };
    }),
    requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: perm.bg })),
    hasServicesEnabledAsync: async () => true,
  };
});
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
import { Stat } from '../src/ui/components';
import { ChartLegend } from '../src/ui/ChartFrame';
import { driveNetWords, driveSummaryWords, type DriveNetVerdict } from '../src/ui/driveVerdict';
import { whenLabel } from '../src/app/(tabs)/trips';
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
/** The summary card (the View carrying its testID), and its text alone. */
const summaryCard = (r: ReactTestRenderer) => r.root.findAll((n) => n.props?.testID === 'trip-summary' && (n.type as unknown) === 'View')[0];
const summaryText = (r: ReactTestRenderer) => summaryCard(r).findAll((n) => (n.type as unknown) === 'Text')
  .filter((n) => !n.parent || (n.parent.type as unknown) !== 'Text').map(hostText).join(' | ');
/** The summary's tiles, as their props: label, value, unit, hint. */
const tiles = (r: ReactTestRenderer) => summaryCard(r).findAllByType(Stat)
  .map((n) => ({ label: n.props.label, prefix: n.props.prefix, value: n.props.value, unit: n.props.unit, hint: n.props.hint }));
/** The summary's pills, as label and colour. */
const summaryPills = (r: ReactTestRenderer) => summaryCard(r).findAll((n) => typeof n.props?.label === 'string'
  && typeof n.props?.color === 'string' && typeof n.type !== 'string').map((n) => ({ label: n.props.label, color: n.props.color }));
const open = async (r: ReactTestRenderer, id: string) => { await act(async () => { vehicleToggle(r, id).props.onPress(); }); await settle(); };

const DROP_DOWNS = ['trip-charge-toggle', 'trip-started-toggle', 'trip-current-toggle', 'trip-route-toggle', 'trip-ended-toggle', 'trip-electrical-toggle', 'trip-starts-toggle'];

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

beforeEach(() => {
  resetFixture();
  Object.assign(require('expo-location').__perm, { fg: 'granted', bg: 'granted' });
});

afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
});

afterAll(() => { jest.useRealTimers(); });

describe('E37: the drive screen, collapsed', () => {
  it('the summary: when, which car, three plain tiles and the words - no amp-hour figure, band, sentence or caveat', async () => {
    const r = await mount(tGained);
    const top = summaryText(r);
    // The title is when; the car is its own line (the old "car · 20 min" is the subtitle and the Duration tile).
    expect(top.startsWith(`${whenLabel(tGained)} | ${FIX.vehicleName} | `)).toBe(true);
    expect(tiles(r)).toEqual([
      { label: 'Distance', prefix: 'about', value: expect.stringMatching(/^\d+\.\d$/), unit: 'mi', hint: undefined },
      { label: 'Duration', prefix: undefined, value: '20', unit: 'min', hint: undefined },
      { label: 'Starts', prefix: undefined, value: '—', unit: undefined, hint: 'none recorded' },
    ]);
    expect(summaryPills(r)).toEqual([{ label: 'Battery gained charge', color: lightTheme.good }]);
    // Its refused row stays beside the words they were worked out without (the Trips tab's line).
    expect(top).toContain('1 implausible reading excluded');
    // The figures, the sentence and the caveat are under Details > Charge in and out.
    expect(top).not.toContain('Net charge');
    expect(top).not.toMatch(/\d Ah/);
    expect(top).not.toContain('±');
    expect(top).not.toContain('The alternator replaced more than the drive used');
    expect(top).not.toContain('Amp-hours are approximate');
    expect(top).not.toMatch(/mph|speed/i);
    expect(flat(r)).not.toContain('either way');
    expect(r.root.findAll((n) => n.props?.testID === 'trip-caveat-toggle')).toHaveLength(0);
  });

  it('E46 QA defect 3: at the largest text size each tile in the wrapping row is wide enough for its figure', async () => {
    const { PixelRatio } = require('react-native');
    const { statFigureWidth } = require('../src/ui/drive/summaryStats');
    const spy = jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(3.1);
    try {
      const r = await mount(tGained);
      const cell = (k: string) => StyleSheet.flatten(r.root.findAll((n) => n.props?.testID === `trip-summary-stat-${k}`
        && (n.type as unknown) === 'View')[0].props.style);
      const [d, du, st] = tiles(r);
      expect(cell('distance').flexBasis).toBe(statFigureWidth({ prefix: d.prefix, value: d.value, unit: d.unit }, 3.1));
      expect(cell('duration').flexBasis).toBe(statFigureWidth({ value: du.value, unit: du.unit }, 3.1));
      expect(cell('starts').flexBasis).toBe(statFigureWidth({ value: st.value }, 3.1));
      // A cell wraps rather than shrink below its basis, and never runs past the card.
      for (const k of ['distance', 'duration', 'starts']) expect(cell(k)).toMatchObject({ flexGrow: 1, maxWidth: '100%', flexDirection: 'row' });
      // The number is still there: the Distance tile keeps its prefix, figure and unit.
      expect(d).toEqual({ label: 'Distance', prefix: 'about', value: expect.stringMatching(/^\d+\.\d$/), unit: 'mi', hint: undefined });
    } finally {
      spy.mockRestore();
    }
  });

  it('Details is below the map, under a quiet header: the summary, the map, then the rows', async () => {
    const r = await mount(tGained);
    const text = flat(r);
    const at = (s: string) => text.indexOf(s);
    expect(at(FIX.vehicleName)).toBeGreaterThan(-1);
    expect(at('Alternator charging')).toBeGreaterThan(at('Battery gained charge'));
    expect(at('Details')).toBeGreaterThan(at('Battery drawn down'));
    expect(at('Charge in and out')).toBeGreaterThan(at('Details'));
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
    // Under it, the legend for its two colours; the caption in full is under Route.
    const mapCard = r.root.findAll((n) => n.props?.testID === 'trip-map' && (n.type as unknown) === 'View')[0];
    const legend = mapCard.findAll((n) => n.props?.testID === 'trip-map-legend' && (n.type as unknown) === 'View')[0];
    expect(legend.findAll((n) => (n.type as unknown) === 'Text').map(hostText)).toEqual(['Alternator charging', 'Battery drawn down']);
    // E46 A.5 / C.1.2 (P2): the hand-built swatches became the one ChartLegend; its items carry the direction colours
    // (A.4.2), drawn as the route's own line.
    const chartLegend = mapCard.findAllByType(ChartLegend)[0];
    expect(chartLegend.props.items.map((i: any) => [i.kind, i.color, i.label])).toEqual([
      ['line', lightTheme.good, 'Alternator charging'], ['line', lightTheme.bad, 'Battery drawn down']]);
    expect(flat(r)).not.toContain('location fixes · about');
    // The Distance tile is the caption's figure.
    await open(r, 'trip-route-toggle');
    const miles = tiles(r)[0].value;
    expect(flat(r)).toContain(`121 location fixes · about ${miles} mi travelled. The line is green where the alternator was charging and red where the battery was being drawn down.`);
  });

  it('every other card is a closed drop-down that says what is under it', async () => {
    const r = await mount(tGained);
    for (const id of DROP_DOWNS) expect([id, vehicleToggle(r, id)?.props.accessibilityState.expanded]).toEqual([id, false]);
    for (const id of ['trip-charge', 'trip-started', 'trip-current', 'trip-route', 'trip-ended', 'trip-electrical', 'trip-starts']) {
      expect([id, r.root.findAll((n) => n.props?.testID === id).length]).toEqual([id, 0]);
    }
    const text = flat(r);
    expect(text).not.toContain('readings. Green is charge going in');
    expect(text).not.toContain('terminal voltage (not rested)');
    expect(summaryOf(r, 'trip-charge-toggle').text).toBe('Net, put in and taken out, each with its band');
    expect(summaryOf(r, 'trip-current-toggle').text).toMatch(/^\d+ readings$/);
    expect(summaryOf(r, 'trip-route-toggle')).toEqual({ text: '121 location fixes', color: lightTheme.textDim });
    expect(summaryOf(r, 'trip-ended-toggle').text).toMatch(/^Engine off /);
    expect(summaryOf(r, 'trip-electrical-toggle')).toEqual({ text: 'Alternator, average 14.10 V', color: lightTheme.textDim });
    // RE-PINNED by E46 QA defect 15 (A.2.4: "start", never the retired "crank"). Was 'No crank was recorded for this drive'.
    expect(summaryOf(r, 'trip-starts-toggle').text).toBe('No start was recorded for this drive');
  });

  it('a closed row still says the bad news: the alternator caution, in its colour', async () => {
    const r = await mount(tLow);
    // E46 A.4.2 (P2): a closed row's warning summary is coloured text, so it is watchText (light watch is 2.49:1).
    expect(summaryOf(r, 'trip-electrical-toggle')).toEqual({ text: expect.stringMatching(/^The alternator averaged below 13\.\d\d V$/), color: lightTheme.watchText });
    expect(flat(r)).not.toContain('That is low for a running engine');
  });

  it('the summary carries the alternator caution when the code raises it, and no word for the charging system otherwise', async () => {
    const low = await mount(tLow);
    expect(summaryPills(low)).toEqual([
      { label: 'No clear gain or loss', color: lightTheme.textDim },
      { label: 'Charging voltage was low', color: lightTheme.watch },
    ]);
    await act(async () => { low.unmount(); });
    tree = null;
    // Not raised: no "normal" - nothing judges that.
    const gained = await mount(tGained);
    expect(summaryPills(gained).map((p) => p.label)).toEqual(['Battery gained charge']);
    expect(summaryText(gained)).not.toMatch(/normal|Charging/);
  });

  it('a drive with no route says so in its tile and its Route row, and draws no legend', async () => {
    const r = await mount(tLow);
    expect(tiles(r)[0]).toEqual({ label: 'Distance', prefix: undefined, value: '—', unit: undefined, hint: 'no route recorded' });
    expect(summaryOf(r, 'trip-route-toggle').text).toBe('No route recorded');
    expect(r.root.findAll((n) => n.props?.testID === 'trip-map-legend')).toHaveLength(0);
    await open(r, 'trip-route-toggle');
    expect(flat(r)).toContain('The route is drawn here when the phone recorded locations during the drive.');
  });

  it('a location setting that cuts the route short is the Route row\'s closed summary, in the watch colour', async () => {
    Object.assign(require('expo-location').__perm, { bg: 'denied' });
    const r = await mount(tGained);
    expect(summaryOf(r, 'trip-route-toggle')).toEqual({ text: 'Location is set to "While Using"', color: lightTheme.watchText });
    expect(flat(r)).not.toContain('so the route stops whenever the phone is locked');
    await open(r, 'trip-route-toggle');
    expect(flat(r)).toContain('Location is set to "While Using", so the route stops whenever the phone is locked. Allow "Always" for BatteryBuddy to record whole drives - tap here.');
  });

  /** The Route row's location control: the button in the opened Route section. */
  const routeControl = (r: ReactTestRenderer) => r.root.findAll((n) => n.props?.testID === 'trip-route' && (n.type as unknown) === 'View')[0]
    .findAll((n) => n.props?.accessibilityRole === 'button' && typeof n.props?.onPress === 'function')[0];

  it('E41: location never asked - the Route row\'s control shows the system prompt, not a Settings page with no Location row', async () => {
    // THE BUG (Chris, 2026-11-12): this tap went straight to Linking.openSettings, and on a phone iOS had never asked
    // about location, Settings › BatteryBuddy had no Location row to switch on.
    const Location = require('expo-location');
    const { Linking } = require('react-native');
    Object.assign(Location.__perm, { fg: 'undetermined', bg: 'undetermined' });
    Location.requestForegroundPermissionsAsync.mockClear();
    Linking.openSettings.mockClear();
    const r = await mount(tGained);
    await open(r, 'trip-route-toggle');
    await act(async () => { routeControl(r).props.onPress(); });
    await settle();
    expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(Linking.openSettings).not.toHaveBeenCalled();
  });

  it('E41: location never asked - the Route row says so, and offers to allow it, rather than calling it off', async () => {
    Object.assign(require('expo-location').__perm, { fg: 'undetermined', bg: 'undetermined' });
    const r = await mount(tGained);
    expect(summaryOf(r, 'trip-route-toggle')).toEqual({ text: 'Location not allowed yet', color: lightTheme.watchText });
    await open(r, 'trip-route-toggle');
    expect(flat(r)).toContain('BatteryBuddy has not asked for location on this phone yet, so no route can be recorded. Tap here to allow it.');
  });

  it('E41: location refused - the control opens Settings (where the row now is), and asks nothing', async () => {
    const Location = require('expo-location');
    const { Linking } = require('react-native');
    Object.assign(Location.__perm, { fg: 'denied', bg: 'denied' });
    Location.requestForegroundPermissionsAsync.mockClear();
    Linking.openSettings.mockClear();
    const r = await mount(tGained);
    expect(summaryOf(r, 'trip-route-toggle')).toEqual({ text: 'Location is off for BatteryBuddy', color: lightTheme.watchText });
    await open(r, 'trip-route-toggle');
    expect(flat(r)).toContain('Location is off for BatteryBuddy, so no route can be recorded. Allow it in Settings - tap here.');
    await act(async () => { routeControl(r).props.onPress(); });
    await settle();
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it('a closed row still says the bad news: a partly recorded start, in the pill\'s colour', async () => {
    const r = await mount(tPartial);
    // RE-PINNED by E46 QA defect 15 (A.2.4: "start", never the retired "crank"). Was 'crank #13, partly recorded - no dip
    // measured'; the colour and the refusal are unchanged.
    expect(summaryOf(r, 'trip-started-toggle')).toEqual({ text: 'Start #13, partly recorded - no dip measured', color: lightTheme.watchText });
    expect(flat(r)).not.toMatch(/crank #\d/);
    expect(summaryOf(r, 'trip-starts-toggle')).toEqual({ text: '1 of 1 partly recorded', color: lightTheme.watchText });
    expect(tiles(r)[2]).toEqual({ label: 'Starts', prefix: undefined, value: '1', unit: undefined, hint: undefined });
    expect(flat(r)).toContain('1 start');
    expect(flat(r)).not.toContain('dipped to 11.38');
  });

  it('a drive in an excluded window: "Charge not judged" on top and on its closed row, the refusal in full under it', async () => {
    const r = await mount(tExcluded);
    // No direction and no figure on top: only that its charge is not judged, in the neutral colour.
    expect(summaryPills(r)).toEqual([{ label: 'Charge not judged on this drive', color: lightTheme.textDim }]);
    expect(summaryText(r)).not.toMatch(/gained|lost|gain or loss/);
    expect(flat(r)).not.toContain('This drive falls in a window excluded for current');
    // RE-PINNED by E46 QA pass 2 (was: the closed row named the window in the watch colour, "In a window excluded for
    // current (ground test) - not comparable"; Chris: "Can you just remove the warnings period"). Closed, the row says
    // the Drives list's neutral phrase in the dim colour, and no window jargon.
    expect(summaryOf(r, 'trip-charge-toggle')).toEqual({ text: 'Charge not judged on this drive', color: lightTheme.textDim });
    expect(flat(r)).not.toContain('In a window excluded for current');
    await open(r, 'trip-charge-toggle');
    const text = flat(r);
    // Opened, the reason in full - unchanged words, nothing dropped - as a plain caption, not an amber one.
    expect(text).toContain('This drive falls in a window excluded for current (ground test): its amps and amp-hours come from a different measurement setup and are not comparable with other drives.');
    const reason = r.root.findAll((n) => n.props?.testID === 'trip-charge-excluded' && (n.type as unknown) === 'Text');
    expect(reason).toHaveLength(1);
    expect(StyleSheet.flatten(reason[0].props.style).color).not.toBe(lightTheme.watchText);
    expect(text).toContain('No direction is read off this drive: its current was measured under a different setup.');
  });

  it('the summary\'s words are the Trips tab\'s, and an excluded drive\'s say less than its refusal, never more', () => {
    for (const v of ['gained', 'lost', 'unclear', 'unbanded'] as DriveNetVerdict[]) expect(driveSummaryWords(v)).toBe(driveNetWords(v));
    expect(driveSummaryWords('excluded')).toBe('Charge not judged on this drive');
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
    // E46 A.4.2 / C.1.2 (P2): coloured text is the *Text shade (light-mode good is 2.32:1 on surface); the verdict
    // still picks green.
    expect(StyleSheet.flatten(net.props.style).color).toBe(lightTheme.goodText);
    // The words' sentence and the calibration caveat, beside the figures they explain.
    expect(text).toContain('The alternator replaced more than the drive used, which is what a healthy charging system does.');
    expect(text).toMatch(/About these numbers This monitor's current channel has never been zeroed.*either way/);   // E47: renamed from the amber "Amp-hours are approximate"
  });

  it('the caveat is a tap inside Charge in and out, closed until asked for', async () => {
    const r = await mount(tGained);
    await open(r, 'trip-charge-toggle');
    const caveat = vehicleToggle(r, 'trip-caveat-toggle');
    expect(caveat.props.accessibilityState.expanded).toBe(false);
    // E47: a plain "About these numbers" line, not the amber "Amp-hours are approximate".
    expect(flat(r)).toContain('About these numbers');
    expect(flat(r)).not.toContain('Amp-hours are approximate');
    expect(caveat.props.color).not.toBe(lightTheme.watch);
    expect(caveat.props.color).not.toBe(lightTheme.watchText);
    expect(flat(r)).not.toContain('either way');
    await act(async () => { caveat.props.onPress(); });
    expect(flat(r)).toMatch(/This monitor's current channel has never been zeroed.*either way/);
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

describe('E47: a drive still going says "so far" on every total the rest of it would add to', () => {
  it('Distance, Duration, Starts, the route caption and the starts row: "so far"; the words "In progress", no card', async () => {
    // A drive whose last reading is a minute old, with a start and a route: still going (domain/driveEnd.ts 'fresh').
    const now = Math.floor(Date.now() / 1000);
    const tOpen = now - 14 * 60;
    const rows: Row[] = [];
    for (let s = 0; s <= 13 * 60; s += 10) rows.push({ epochS: tOpen + s, volts: 14.1, amps: 18, tempC: working(22, s), soc: null });
    await DB.insertSamples(FIX.deviceId, rows as any);
    for (let i = 0; i <= 78; i++) await DB.recordLocation(FIX.deviceId, { epochS: tOpen + 10 * i, lat: 33.1 + i * 0.0004, lng: -96.8 + i * 0.0002 });
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [{ ...PARTIAL_13(tOpen - 5), seq: 14 }]);

    const r = await mount(tOpen);
    expect(tiles(r)).toEqual([
      { label: 'Distance', prefix: 'about', value: expect.stringMatching(/^\d+\.\d$/), unit: 'mi', hint: 'so far' },
      { label: 'Duration', prefix: undefined, value: '13', unit: 'min', hint: 'so far' },
      { label: 'Starts', prefix: undefined, value: '1', unit: undefined, hint: 'so far' },
    ]);
    expect(summaryPills(r).map((p) => p.label)).toEqual(['In progress', 'Battery gained charge so far']);
    expect(flat(r)).not.toContain('The rest of this drive is not here yet');
    expect(vehicleToggle(r, 'trip-starts-toggle').findAll((n) => (n.type as unknown) === 'Text').map(hostText)).toContain('1 start so far');
    await open(r, 'trip-route-toggle');
    expect(flat(r)).toMatch(/79 location fixes · about \d+\.\d mi travelled so far\. The line/);
  });
});
