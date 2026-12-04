/**
 * E30 (Chris, 2026-11-10): the Trips tab like the car screen (E25) - "cleaner, easier to read. We can still see all
 * the information we want, but with a nice drop-down ... if someone wants to see more detail, then they certainly
 * can." What this pins:
 *   - collapsed: each drive shows when, how long, which car and one line in words. No amp-hour figure is on the
 *     simple view, so none is ever shown without its band. A drive in a window excluded for current shows the
 *     neutral "Charge not judged on this drive" (never a direction), with its refusal in full as the first line under
 *     Details, in plain text (E46 QA defect 2: no warning on the list). The implausible-readings count stays on the
 *     simple view;
 *   - the words and the net figure's colour come from one verdict (ui/driveVerdict.ts), so they never disagree, and
 *     they follow the printed number;
 *   - the starts with no drive and the events that were not a start are closed rows that still name their count;
 *   - opened, every figure is back beside its band, and every listed start beside its reason.
 * The collapsed default is asserted here on purpose: every other screen test reads the tab with everything open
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
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __router: router,
    useLocalSearchParams: () => ({}),
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));

import * as DB from '../src/db';
import { FIX, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures, vehicleToggle } from '../test-utils/vehicleDisclosures';
import { lightTheme } from '../src/ui/theme';
import { driveExcludedText, driveNetColor, driveNetVerdict, driveNetWords } from '../src/ui/driveVerdict';

const NOW = Math.floor(Date.now() / 1000);
const H = 3600;
type Row = { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null };
/** A working sensor: one LSB of movement every 10 minutes (a flat value for 3 h is a stuck one under B1.6). */
const working = (base: number, s: number) => base + (Math.floor(s / 600) % 2) * 0.0625;

const tGained = NOW - 2 * 86400;
const tLost = NOW - 1.5 * 86400;
const tUnclear = NOW - 86400;
const tExcluded = NOW - 0.5 * 86400;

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
async function mount(): Promise<ReactTestRenderer> {
  const T = require('../src/app/(tabs)/trips').default;
  await act(async () => { tree = TestRenderer.create(<T />); });
  await settle();
  return tree!;
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');

beforeAll(async () => {
  require('../src/app/(tabs)/trips');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
  const rows: Row[] = [];
  const park = (from: number, mins: number) => {
    for (let s = 60; s <= mins * 60; s += 60) rows.push({ epochS: from + s, volts: 12.62, amps: -0.2, tempC: working(25, s), soc: null });
  };
  // Gained: 20 min at 18 A, one row at the +1,250 A rail (refused, counted: "1 implausible reading excluded").
  for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: tGained + s, volts: 14.1, amps: s === 600 ? 1250 : 18, tempC: working(25, s), soc: null });
  park(tGained + 20 * 60, 60);
  // Lost: 10 min with the alternator up and 10 A going out.
  for (let s = 0; s <= 10 * 60; s += 10) rows.push({ epochS: tLost + s, volts: 14.0, amps: -10, tempC: working(25, s), soc: null });
  park(tLost + 10 * 60, 60);
  // Unclear: 3 min at 50 mA, a net well inside its band.
  for (let s = 0; s <= 3 * 60; s += 10) rows.push({ epochS: tUnclear + s, volts: 14.0, amps: 0.05, tempC: working(25, s), soc: null });
  park(tUnclear + 3 * 60, 60);
  // Excluded: a good charge, inside a ground-test window.
  for (let s = 0; s <= 10 * 60; s += 10) rows.push({ epochS: tExcluded + s, volts: 14.1, amps: 15, tempC: working(25, s), soc: null });
  park(tExcluded + 10 * 60, 60);
  await DB.insertSamples(FIX.deviceId, rows as any);
  const { annotationId } = require('../src/domain/dataQuality');
  await DB.upsertAnnotation({
    id: annotationId(FIX.deviceId, 'GROUND_TEST', tExcluded - 60), device_id: FIX.deviceId, kind: 'GROUND_TEST',
    from_s: tExcluded - 60, to_s: tExcluded + 15 * 60, source: 'owner', detector: null, detector_version: null,
    params: null, note: 'test', retracted_at: null, created_at: NOW, updated_at: NOW,
  } as any);
}, 180_000);

beforeEach(() => { resetFixture(); });

afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
});

afterAll(() => { jest.useRealTimers(); });

describe('E30: the Trips tab, collapsed', () => {
  it('each drive: when, how long, which car and its line in words - and no amp-hour figure, so none without its band', async () => {
    const r = await mount();
    const text = flat(r);
    expect(text).toContain('4 drives');
    expect(text).toContain(FIX.vehicleName);
    expect(text).toContain('20 min');
    expect(text).toContain('Battery gained charge');
    expect(text).toContain('Battery lost charge');
    expect(text).toContain('No clear gain or loss');
    // The figures are under Details: no net, no band, no alternator voltage on the simple view.
    expect(text).not.toContain('Net charge');
    expect(text).not.toMatch(/\d Ah/);
    expect(text).not.toContain('±');
    expect(text).not.toContain('Alternator');
    // RE-PINNED by E47 (Chris, 2026-12-02: "Can you also remove this"): no amber caveat card over the list. Each
    // drive's caveat is under its own Details (the opened test below).
    expect(text).not.toContain('Amp-hours are approximate');
    expect(text).not.toContain('About these numbers');
    // Every drive here has its engine-off row: no end label on any of them (domain/driveEnd.ts).
    expect(text).not.toMatch(/at least|so far|In progress|Last reading/);
    // Four drives, four closed Details, each reachable by its testID.
    const toggles = r.root.findAll((n) => typeof n.type === 'string' && n.props?.testID === 'trips-drive-details-toggle');
    expect(toggles).toHaveLength(4);
    for (const tg of toggles) expect(tg.props.accessibilityState.expanded).toBe(false);
  });

  it('the implausible-readings count stays on the simple view; an excluded drive gets no direction, in a neutral word, with no warning', async () => {
    const r = await mount();
    const text = flat(r);
    // RE-PINNED by E46 QA defect 2 (Chris, 2026-12-02, of the drive screens: "Can you just remove the warnings
    // period"; A.8.5: no warning on the list). The refusal was on the simple view in the watch colour; it is now the
    // first line under that drive's Details (the opened test below), and the simple view still gives no direction.
    expect(text).not.toContain('In a window excluded for current');
    // E46 A.9 row 37a: "implausible readings excluded" is "{n} odd readings left out" on the list.
    expect(text).toContain('1 odd reading left out');
    expect(text).not.toContain('implausible reading');
    // Four drives, four lines in words: the excluded one has the Drive screen's neutral phrase, never a direction.
    const pills = r.root.findAll((n) => typeof n.props?.label === 'string' && typeof n.props?.color === 'string'
      && /charge|gain or loss|judged/.test(n.props.label));
    expect(pills.map((p) => p.props.label).sort()).toEqual(['Battery gained charge', 'Battery lost charge', 'Charge not judged on this drive', 'No clear gain or loss']);
    expect(pills.find((p) => p.props.label === 'Charge not judged on this drive')!.props.color).toBe(lightTheme.textDim);
  });

  it('the words take the colour the figure takes: gained green, lost red, no direction dim', async () => {
    const r = await mount();
    const colorOf = (label: string) => r.root.findAll((n) => n.props?.label === label && typeof n.props?.color === 'string')[0].props.color;
    expect(colorOf('Battery gained charge')).toBe(lightTheme.good);
    expect(colorOf('Battery lost charge')).toBe(lightTheme.bad);
    expect(colorOf('No clear gain or loss')).toBe(lightTheme.textDim);
  });

  it('the starts with no drive are a closed row that names its count; its rows and caption are one tap away', async () => {
    const r = await mount();
    const text = flat(r);
    expect(text).toContain('3 starts with no drive');
    expect(text).toContain('The engine turned over, but no drive followed');
    expect(text).not.toContain('V dip');
    expect(text).not.toContain('The engine turned over but the alternator did not run');
    const row = vehicleToggle(r, 'trips-loose-starts-toggle');
    expect(row.props.accessibilityState.expanded).toBe(false);
    await act(async () => { row.props.onPress(); });
    const open = flat(r);
    expect(open).toContain('The engine turned over but the alternator did not run for long enough to count as a journey');
    expect(open.match(/\d+\.\d\d V dip/g)).toHaveLength(3);
  });
});

describe('E30: the Trips tab, everything open', () => {
  it('every net is back beside its band, in the colour of its line in words, with the alternator and the starts', async () => {
    const r = await mount();
    await openVehicleDisclosures(r);
    await settle();
    const text = flat(r);
    expect(text.match(/Net charge [+-] ?\d+\.\d+ Ah (± \d+\.\d+ Ah|band open)/g)).toHaveLength(4);
    expect(text.match(/Alternator \d+\.\d\d V/g)).toHaveLength(4);
    expect(text.match(/Starts (\d+|—)/g)).toHaveLength(4);
    // With everything open: the refusal (under its drive's Details, in plain text, above the figure) and the count.
    expect(text).toContain('In a window excluded for current (ground test) - not comparable');
    const refusal = r.root.findAll((n) => n.props?.testID === 'trips-drive-excluded' && (n.type as unknown) === 'Text');
    expect(refusal).toHaveLength(1);
    expect([lightTheme.watch, lightTheme.watchText]).not.toContain(StyleSheet.flatten(refusal[0].props.style).color);
    expect(text).toMatch(/In a window excluded for current \(ground test\) - not comparable Net charge/);
    expect(text).toContain('1 odd reading left out');   // E46 A.9 row 37a (was "1 implausible reading excluded")
    // Per card: the figure's colour is the line's colour (the excluded drive's figure is dim, as it always was).
    const cards = r.root.findAll((n) => n.props?.testID === 'trips-drive-details' && (n.type as unknown) === 'View');
    expect(cards).toHaveLength(4);
    const shown = cards.map((c) => {
      const fig = c.findAll((n) => (n.type as unknown) === 'Text' && /^[+-]?\d+\.\d+ Ah$/.test(hostText(n)))[0];
      return StyleSheet.flatten(fig.props.style).color;
    }).sort();
    expect(shown).toEqual([lightTheme.bad, lightTheme.good, lightTheme.textDim, lightTheme.textDim].sort());
    // E47: the calibration caveat that was the list's amber card is one tap into each drive's Details, in plain text.
    expect(text.match(/About these numbers This monitor's current channel has never been zeroed/g)).toHaveLength(4);
    expect(text).not.toContain('Amp-hours are approximate');
    for (const c of r.root.findAll((n) => n.props?.testID === 'trips-drive-caveat-toggle' && typeof n.props?.color === 'string')) {
      expect(c.props.color).not.toBe(lightTheme.watch);
    }
  });
});

describe('ui/driveVerdict: one verdict for the words and the colour', () => {
  const cal = (zeroed: boolean) => ({ deviceId: 'x', zeroed }) as any;
  const bands = (netVerdict: 'in' | 'out' | 'unknown', zeroed = false, excl: string[] = []) =>
    ({ netVerdict, currentExcludedBy: excl, calApplied: cal(zeroed) }) as any;

  it('no band, no direction', () => {
    expect(driveNetVerdict({ netAh: 2 }, undefined)).toBe('unbanded');
    expect(driveNetWords('unbanded')).toBe('Not judged yet');
    expect(driveNetColor(lightTheme, 'unbanded')).toBe(lightTheme.textDim);
  });
  it('an excluded window wins over a direction, and has no words: its refusal is shown in full', () => {
    const b = bands('in', false, ['GROUND_TEST', 'INSTALL_CHANGE']);
    expect(driveNetVerdict({ netAh: 2 }, b)).toBe('excluded');
    expect(driveNetWords('excluded')).toBeNull();
    expect(driveExcludedText(b)).toBe('In a window excluded for current (ground test, install change) - not comparable');
    expect(driveExcludedText(bands('in'))).toBeNull();
  });
  it('a band that spans zero has no direction', () => {
    expect(driveNetVerdict({ netAh: 0.3 }, bands('unknown'))).toBe('unclear');
  });
  it('the colour follows the printed number: a net printed as 0.0 is neither a gain nor a loss', () => {
    // Unzeroed prints one decimal: 0.04 is "+0.0", -0.03 is "-0.0".
    expect(driveNetVerdict({ netAh: 0.04 }, bands('in'))).toBe('unclear');
    expect(driveNetVerdict({ netAh: -0.03 }, bands('out'))).toBe('unclear');
    // Zeroed prints two: 0.04 is "+0.04".
    expect(driveNetVerdict({ netAh: 0.04 }, bands('in', true))).toBe('gained');
  });
  it('a direction, in its colour', () => {
    expect(driveNetVerdict({ netAh: 1.2 }, bands('in'))).toBe('gained');
    expect(driveNetVerdict({ netAh: -1.2 }, bands('out'))).toBe('lost');
    expect(driveNetColor(lightTheme, 'gained')).toBe(lightTheme.good);
    expect(driveNetColor(lightTheme, 'lost')).toBe(lightTheme.bad);
    expect(driveNetWords('gained')).toBe('Battery gained charge');
    expect(driveNetWords('lost')).toBe('Battery lost charge');
  });
});

describe('E47: a drive still going, on the list', () => {
  it('its duration, battery words, net and starts read "so far"; a neutral "In progress"; its end line, no card', async () => {
    // Last here: it adds a fifth drive. Its last reading is a minute old, so it is still going (domain/driveEnd.ts).
    const now = Math.floor(Date.now() / 1000);
    const tOpen = now - 14 * 60;
    const rows: Row[] = [];
    for (let s = 0; s <= 13 * 60; s += 10) rows.push({ epochS: tOpen + s, volts: 14.1, amps: 18, tempC: working(22, s), soc: null });
    await DB.insertSamples(FIX.deviceId, rows as any);
    const r = await mount();
    const card = () => r.root.findAll((n) => n.props?.testID === 'trips-drive-details-toggle' && typeof n.props?.onPress === 'function')[0];
    const text = flat(r);
    expect(text).toContain('13 min so far');
    expect(text).toMatch(/In progress .*Battery gained charge so far/);
    expect(text).not.toContain('The rest of this drive is not here yet');
    await act(async () => { card().props.onPress(); });
    await settle();
    const details = flat(r);
    expect(details).toMatch(/Net charge so far \+ ?\d+\.\d+ Ah/);
    expect(details).toMatch(/Starts so far —/);
    expect(details).toMatch(/In progress · last reading [^.]+\. Open the drive for why\./);
  });
});
