/**
 * E46 P1a: the vehicle screen's honesty pins (spec C.3 "P1a acceptance", A.7, A.8.2, A.2.3), at the five QA widths.
 *
 * THE HONESTY RULE (CLAUDE.md) is what this file is for: a summary may drop precision but never add certainty. So:
 *  - a provisional / withheld / unknown health is never green - not the status, not the number, not the words, and the
 *    hero carries no pill;
 *  - a health interval that spans a line reads "Uncertain - have it tested", never "Healthy";
 *  - the status follows the charge the dial prints (live), says "was" of an old rest, and speaks of an old health
 *    figure in the past tense;
 *  - tiers sit one tap away (E25), a withheld charge stays "—", a wide one keeps its range at Glance (E40), no "≈"
 *    anywhere (E15) and no health range at all (E21);
 *  - the live current is never printed without its ±, and while the channel is not zeroed a plain line says how far off
 *    it can be, with the verbatim caveat one tap away;
 *  - a NO_START start is "No start", never "Normal", and a partly recorded one says both, in red;
 *  - with the wear trend at the line, Technical details says so verbatim while closed;
 *  - a live frame is a reading: the status never says "No recent readings" beside a Live chip;
 *  - no Pressable in the hero disconnects the monitor; Disconnect does, only after its confirmation;
 *  - each Bluetooth error has its row, and a generic failure is said only about this row's own attempt.
 *
 * These render the real screen on the fixture store (test-utils/storeFixture) with summaries built from the real
 * domain functions (computeSoh, provisionalSoh); the statuses come from the screen, not from batteryStatus directly.
 */
import React from 'react';
import { Alert } from 'react-native';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(180_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null,
  isCloudConfigured: () => false,
  signOutCloud: async () => {},
  ensureSession: async () => null,
}));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
jest.mock('../src/lib/firmwareUpdate', () => ({
  ...jest.requireActual('../src/lib/firmwareUpdate'),
  checkForUpdate: jest.fn(async () => ({ state: 'no_releases' })),
}));
jest.mock('../src/lib/permissions', () => ({
  ...jest.requireActual('../src/lib/permissions'),
  openAppSettings: jest.fn(async () => {}),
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
import { CFlag, TFlag } from '../src/device/contract';
import { lightTheme, healthLabel, healthColor, textOn } from '../src/ui/theme';
import { Pill } from '../src/ui/components';
import { gaugeView, parkedCurrentText } from '../src/domain/vehicleView';
import { SOC_LOW_PCT } from '../src/domain/alerts';
import { DISCONNECT_BODY, DISCONNECT_TITLE } from '../src/ui/vehicle/BatteryAndMonitor';
import { FIX, fixtureStore, fixtureTelemetry, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { QA_WIDTHS, setWindow, WINDOWS } from '../test-utils/window';
import { openVehicleDisclosures, vehicleToggle } from '../test-utils/vehicleDisclosures';
import type { VehicleSummary } from '../src/state/store';

const HEIGHT: Record<number, number> = { 390: 844, 744: 1133, 834: 1194, 1032: 1376, 1376: 1032 };
const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };
const SE = () => require('../src/domain/sohEstimation') as typeof import('../src/domain/sohEstimation');
const NOW_S = () => Math.floor(Date.now() / 1000);
const TIER_WORD = /\b(Confirmed|Good|Estimated|Rough|Withheld)\b/;

async function settle() {
  for (let i = 0; i < 8; i++) {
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
function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
const flat = (s: string) => s.replace(/\s+/g, ' ');
/** The text under a test instance (host strings only), words spaced. */
const under = (n: ReactTestInstance | string): string =>
  flat(typeof n === 'string' ? n : n.children.map(under).join(' ')).trim();

async function render(width: number): Promise<ReactTestRenderer> {
  await unmountAll();
  setWindow(width, HEIGHT[width]);
  setParams({ id: FIX.vehicleId });
  const V = require('../src/app/vehicle/[id]').default;
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(<V />); });
  mounted.add(tree!);
  await settle();
  return tree!;
}
const byId = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string')[0];
const composite = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id && typeof n.type !== 'string')[0];
const textById = (tree: ReactTestRenderer, id: string) => { const n = byId(tree, id); return n ? under(n) : null; };
async function press(tree: ReactTestRenderer, id: string) {
  const t = vehicleToggle(tree, id);
  expect(t).toBeDefined();
  await act(async () => { t.props.onPress(); });
  await settle();
}

/* ------------------------------------------------------------------ summaries from the real domain */

function cranksAt(h: number, newestS: number, over: Record<string, unknown> = {}) {
  const se = SE();
  const r25 = se.expectedNewResistance(FIX.ratedCca, 0) * (2 - h);
  const temps = [21, 30, 45, 60, 25];
  return Array.from({ length: 10 }, (_, i) => {
    const T = temps[i % temps.length];
    const r = r25 * se.cdrTempFactor(T);
    return {
      seq: 900 - i, uptimeMs: 0, epochS: newestS - i * 86400, vRest: 12.65, vMin: 12.65 - 600 * r, iPeak: -600, iAtVmin: -600,
      durationMs: 900, rInt: r, ccaEst: 0, tempC: T, sampleCount: 4000, flags: 4, bucketMs: 0.256,
      prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      restClass: 'rested', captureRev: 3, ...over,
    } as any;
  });
}
/** computeSoh over ten rested starts of a battery at linear health h (screens.smoke's sohAt). */
const sohAt = (h: number, newestS: number) => SE().computeSoh({ cranks: cranksAt(h, newestS), ratedCca: FIX.ratedCca, chemistry: 0 } as any);

const base = () => (fixtureStore.getState().fleet as VehicleSummary[])[0];
const withSummary = (over: Partial<VehicleSummary> & Record<string, unknown>) => fixtureStore.setState({ startupError: null, fleet: [{ ...base(), ...over }] });
/** This device does not hold the link: no live frame, no live count. */
const offline = () => fixtureStore.setState({ connection: { phase: 'idle' }, activeDeviceId: null, telemetry: null, liveSoc: null });

beforeAll(async () => {
  require('../src/app/vehicle/[id]');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);
beforeEach(() => { resetFixture(); setWindow(WINDOWS.phone[0], WINDOWS.phone[1]); });
afterEach(async () => {
  await unmountAll();
  jest.clearAllTimers();
  jest.restoreAllMocks();
  setWindow(WINDOWS.phone[0], WINDOWS.phone[1]);
});
afterAll(() => { jest.useRealTimers(); });

/* ------------------------------------------------------------------ health */

describe.each(QA_WIDTHS)('at %i pt', (W) => {
  it('a Corolla-like provisional 80 %: R12, grey everywhere, no "Healthy", no pill in the hero', async () => {
    const nowS = NOW_S();
    const input = { cranks: cranksAt(0.8, nowS - 3600, { vRest: 12.3 }), ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: nowS } as any;
    const soh = SE().computeSoh(input);
    const prov = SE().provisionalSoh(input, soh)!;
    expect(prov).not.toBeNull();
    expect(SE().displaySoh(soh)).toBeNull();
    offline();
    withSummary({ soh, sohProvisional: prov, lastSample: { epoch_s: nowS - 600, volts: 12.62, amps: -0.03, temp_c: 18, soc: null } as any });
    const tree = await render(W);
    // The figure on the dial is the provisional one, at or above the watch line: E24 would colour it green.
    const arc = composite(tree, 'gauge-health');
    const printed = Number(String(arc.props.label).replace('%', '')) / 100;
    expect(printed).toBeGreaterThanOrEqual(SE().SOH_WATCH_BELOW);
    // The status: R12, neutral, never green.
    expect(textById(tree, 'vehicle-status-headline')).toBe("Still learning this battery's health");
    expect(textById(tree, 'vehicle-status-detail')).toBe('Early estimate only so far');
    const headline = byId(tree, 'vehicle-status-headline');
    expect(headline.props.style).not.toEqual(expect.arrayContaining([expect.objectContaining({ color: lightTheme.goodText })]));
    const headColor = [].concat(headline.props.style).map((s: any) => s?.color).filter(Boolean).pop();
    expect(headColor).toBe(lightTheme.unknownText);
    // The number: grey (t.unknown), not green.
    expect(arc.props.color).toBe(lightTheme.unknown);
    expect(arc.props.color).not.toBe(lightTheme.good);
    // The words: never "Healthy".
    const words = textById(tree, 'gauge-health-words')!;
    expect(words).toBe('Early estimate - too soon to call');
    expect(words).not.toContain('Healthy');
    // No pill in the hero (closed): the status and the words carry it.
    const hero = composite(tree, 'vehicle-hero');
    expect(hero.findAllByType(Pill)).toHaveLength(0);
    expect(textById(tree, 'gauge-health-plain')).toBe('Early estimate');
  });

  it('a health interval spanning both lines (Rough): "Uncertain - have it tested", never "Healthy"; no health range anywhere in the hero', async () => {
    const soh = sohAt(0.70, NOW_S() - 3600);
    expect(soh.q?.tier).toBe('rough');
    expect(healthLabel(soh.q)).toBe('Watch or replace - undetermined');
    const range = gaugeView(soh.q).range;
    expect(range).toMatch(/\d+–\d+%/);
    offline();
    withSummary({ soh, sohProvisional: null });
    const tree = await render(W);
    expect(textById(tree, 'gauge-health-words')).toBe('Uncertain - have it tested');
    expect(under(composite(tree, 'vehicle-hero'))).not.toContain('Healthy');
    // The words in the pill's own interval colour (red: the interval reaches below the replace line).
    const words = byId(tree, 'gauge-health-words');
    const wordsColor = [].concat(words.props.style).map((s: any) => s?.color).filter(Boolean).pop();
    expect(wordsColor).toBe(textOn(lightTheme, healthColor(lightTheme, soh.q)));
    // E21: no health range at Glance, nor in "How sure is this?".
    expect(under(composite(tree, 'vehicle-hero'))).not.toContain(range!);
    await press(tree, 'vehicle-gauge-details-toggle');
    const hero = under(composite(tree, 'vehicle-hero'));
    expect(hero).not.toContain(range!);
    expect(hero).not.toMatch(/\d+–\d+\s?%/);
    // The exact label is there, one tap away.
    expect(hero).toContain('Watch or replace - undetermined');
  });

  // Chris, 2026-12-03: "Nothing should turn grey after day old". The headline keeps the good shade; the past tense and
  // the clock glyph say the figure is old.
  it('Good health last measured 20 days ago, data from today: R13b, green, past tense', async () => {
    const nowS = NOW_S();
    // A computed figure, its interval narrowed to wholly above the watch line (as batteryStatus.test's fixture 6 does),
    // so the label is Good; the headline last measured 20 days ago.
    const computed = sohAt(0.97, nowS - 20 * 86400);
    const soh = { ...computed, q: { ...computed.q!, tier: 'estimated' as const, value: 95, lo: 90, hi: 99 } };
    expect(healthLabel(soh.q)).toBe('Good');
    expect(soh.asOfEpochS).toBe(nowS - 20 * 86400);
    offline();
    withSummary({ soh, sohProvisional: null, lastSample: { epoch_s: nowS - 300, volts: 12.62, amps: -0.03, temp_c: 18, soc: null } as any });
    const tree = await render(W);
    expect(textById(tree, 'vehicle-status-headline')).toBe('Health was good when last measured');
    const headline = byId(tree, 'vehicle-status-headline');
    const headColor = [].concat(headline.props.style).map((s: any) => s?.color).filter(Boolean).pop();
    expect(headColor).toBe(lightTheme.goodText);
    expect(headColor).not.toBe(lightTheme.unknownText);
  });

  /* ---------------------------------------------------------------- charge */

  it('a last rest 3 days ago at 40 %, driven since: R7b "Charge was low at the last rest"', async () => {
    const nowS = NOW_S();
    offline();
    withSummary({
      socState: null, lastSample: null,
      lastRest: { epochS: nowS - 3 * 86400, volts: 12.16, tempC: 18.7, tempValid: true, restedS: 12 * 3600, drivenSince: true, prior: null },
    } as any);
    const tree = await render(W);
    const pct = Number(String(composite(tree, 'gauge-charge').props.label).replace('%', ''));
    expect(pct).toBeLessThan(SOC_LOW_PCT);
    expect(textById(tree, 'vehicle-status-headline')).toBe('Charge was low at the last rest');
    expect(textById(tree, 'vehicle-status-detail')).toMatch(/^Drive or charge it soon · last rest, 3 days ago/);
  });

  it('live under 50 % beside a stored 80 %: R7c "Charge is low" - the status follows the dial', async () => {
    const nowS = NOW_S();
    const over = {
      socState: null, tempValid: true,
      chargeInputs: { stop: { stopS: nowS - 23 * 3600, asOfS: nowS - 60 }, board: null, cal: null },
      lastRest: { epochS: nowS - 86400, volts: 12.56, tempC: 18, tempValid: true, restedS: 12 * 3600, drivenSince: false, prior: null },
    } as any;
    // Stored (this device not live): the last rest's figure, not low.
    offline();
    withSummary(over);
    let tree = await render(W);
    const stored = Number(String(composite(tree, 'gauge-charge').props.label).replace('%', ''));
    expect(stored).toBeGreaterThanOrEqual(75);
    expect(textById(tree, 'vehicle-status-headline')).not.toMatch(/Charge (is|was|may be) low/);
    // Live: a parked 12.18 V frame, the engine stopped 23 h ago. The dial prints under 50, and so does the status.
    resetFixture();
    fixtureStore.setState({ liveSoc: null, telemetry: fixtureTelemetry({ volts: 12.18, amps: -0.03, tempC: 18, flags: TFlag.AT_REST }) });
    withSummary(over);
    tree = await render(W);
    const live = Number(String(composite(tree, 'gauge-charge').props.label).replace('%', ''));
    expect(live).toBeLessThan(SOC_LOW_PCT);
    expect(textById(tree, 'vehicle-status-headline')).toBe('Charge is low');
  });

  it('a withheld charge prints "—" and "No number yet"; its reason is one tap away', async () => {
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: fixtureTelemetry({ volts: 12.61, amps: -0.097 }),
    });
    withSummary({ tempValid: false });
    const tree = await render(W);
    const arc = composite(tree, 'gauge-charge');
    expect(arc.props.label).toBe('—');
    expect(flat(textOf(tree.toJSON()))).toContain('State of charge — No number yet');
    expect(flat(textOf(tree.toJSON()))).not.toContain('No number: the temperature was not measured.');
    await press(tree, 'vehicle-gauge-details-toggle');
    expect(flat(textOf(tree.toJSON()))).toContain('No number: the temperature was not measured.');
  });

  // RE-PINNED by E59 (Chris, 2026-12-09, of "40–100% · last rest, 2 days ago": "I said get rid of these"): this printed
  // the range beside the number at Glance (E40). The number and its age stay; the range moves behind the tap with the
  // tier, as a wide health figure's has since E21.
  it('a charge past the Rough bar prints its number and age at Glance, no range (E59); its tier and range only after "How sure is this?" (E25)', async () => {
    fixtureStore.setState({
      liveSoc: { ...(fixtureStore.getState().liveSoc as object), anchored: false, soc: 0.5 } as any,
      telemetry: fixtureTelemetry({ volts: 12.61, amps: -0.097 }),
    });
    const tree = await render(W);
    const arc = composite(tree, 'gauge-charge');
    expect(arc.props.label).toMatch(/^\d+%$/);
    const column = arc.parent as ReactTestInstance;
    const after = column.children.slice(column.children.indexOf(arc) + 1).map((c) => under(c as ReactTestInstance)).join(' ');
    expect(after).toMatch(/^estimate, reads high · /);
    expect(after).not.toMatch(/\d+–\d+%/);
    // VoiceOver reads the gauge's own label: the number and its age, no range (E59).
    const a11y = tree.root.findAll((n) => typeof n.props?.accessibilityLabel === 'string'
      && n.props.accessibilityLabel.startsWith('State of charge') && typeof n.type === 'string')
      .map((n) => n.props.accessibilityLabel as string);
    expect(a11y.length).toBeGreaterThan(0);
    for (const l of a11y) {
      expect(l).toMatch(/^State of charge, \d+ percent, /);
      expect(l).not.toMatch(/\d+–\d+ ?(%|percent)/);
    }
    expect(a11y.some((l) => l.includes('estimate, reads high'))).toBe(true);
    // Closed: no tier word and no range anywhere on the screen.
    expect(flat(textOf(tree.toJSON()))).not.toMatch(TIER_WORD);
    expect(flat(textOf(tree.toJSON()))).not.toMatch(/\d+–\d+%/);
    await press(tree, 'vehicle-gauge-details-toggle');
    expect(under(byId(tree, 'vehicle-gauge-details'))).toMatch(TIER_WORD);
    expect(under(byId(tree, 'vehicle-gauge-details'))).toMatch(/Withheld Range \d+–\d+%/);
  });

  it('no "≈" anywhere, with every disclosure open (E15)', async () => {
    withSummary({ soh: sohAt(0.70, NOW_S() - 3600) });
    const tree = await render(W);
    await openVehicleDisclosures(tree);
    await settle();
    expect(textOf(tree.toJSON())).not.toContain('≈');
  });

  /* ---------------------------------------------------------------- live */

  it('the live current always carries its ±; a plain ± line while unzeroed; the verbatim caveat behind "About this reading"', async () => {
    // RE-PINNED by E52: a parked load of 800 mA (a light left on), not the 97 mA parked draw, which is no longer shown
    // (the next test). Every check below is unchanged.
    fixtureStore.setState({ telemetry: fixtureTelemetry({ amps: -0.8 }) });
    const tree = await render(W);
    const live = under(byId(tree, 'vehicle-live'));
    expect(live).toMatch(/instant reading, 800 mA ± [\d.]+ m?A out of the battery \(not a verdict\)/);
    expect(textById(tree, 'vehicle-live-band')).toMatch(/^Current readings can be off by up to ± [\d.]+ m?A until the monitor's current sensor is zeroed\.$/);
    expect(textById(tree, 'vehicle-live-parked')).toBeNull();
    expect(live).not.toContain('has never been zeroed');
    await press(tree, 'vehicle-live-about-toggle');
    expect(under(byId(tree, 'vehicle-live'))).toContain('has never been zeroed');
  });

  it('E52: a parked draw under 0.5 A is not shown - no figure, no instant or ± line, the reason instead; the caveat stays behind "About this reading"', async () => {
    fixtureStore.setState({ telemetry: fixtureTelemetry({ amps: -0.097 }) });
    const tree = await render(W);
    const live = under(byId(tree, 'vehicle-live'));
    expect(live).toContain('Right now');
    expect(live).toMatch(/Current — not shown while parked/);
    expect(textById(tree, 'vehicle-live-parked')).toBe(parkedCurrentText());
    expect(live).not.toMatch(/instant reading|97 mA|\bmA\b|discharging/);
    expect(textById(tree, 'vehicle-live-band')).toBeNull();
    await press(tree, 'vehicle-live-about-toggle');
    expect(under(byId(tree, 'vehicle-live'))).toContain('has never been zeroed');
  });

  it('a live frame is a reading: never "No recent readings" beside a Live chip; "Updated just now"', async () => {
    const nowS = NOW_S();
    const computed = sohAt(0.97, nowS - 86400);
    const soh = { ...computed, q: { ...computed.q!, tier: 'estimated' as const, value: 95, lo: 90, hi: 99 } };
    expect(healthLabel(soh.q)).toBe('Good');
    const stale = { soh, sohProvisional: null, lastSample: { epoch_s: nowS - 2 * 86400, volts: 12.62, amps: -0.03, temp_c: 18, soc: null } as any };
    // Control: the same car with no link is R13, so the case below is the one the live frame changes.
    offline();
    withSummary(stale);
    let tree = await render(W);
    expect(textById(tree, 'vehicle-status-headline')).toBe('No recent readings');
    // Chris, 2026-12-03: "Nothing should turn grey after day old". The vehicle screen keeps R13's line (E50 hides it only
    // on My Vehicles), in the good shade; the words say the data is old.
    const r13 = [].concat(byId(tree, 'vehicle-status-headline').props.style).map((x: any) => x?.color).filter(Boolean).pop();
    expect(r13).toBe(lightTheme.goodText);
    expect(textById(tree, 'vehicle-status-detail')).toBe('Last data 2 days ago. Health was good then.');
    // Live (the fixture's frame, received now): the stored newest reading is two days old, the monitor is streaming.
    await act(async () => { resetFixture(); withSummary(stale); });
    tree = await render(W);
    expect(textById(tree, 'vehicle-connection-chip')).toBe('Live');
    expect(textById(tree, 'vehicle-status-headline')).not.toBe('No recent readings');
    expect(flat(textOf(tree.toJSON()))).not.toContain('Last data 2 days ago');
    expect(textById(tree, 'vehicle-status-updated')).toBe('Updated just now');
    // The hero's "Updated" and "Why this status" read the same age in the same format (fmtAgo, spec B.4).
    await press(tree, 'vehicle-gauge-details-toggle');
    // E54: Why this status is one tap further, inside "How sure is this?".
    await press(tree, 'vehicle-status-why-toggle');
    expect(under(byId(tree, 'vehicle-status-why'))).toContain('Updated just now');
  });

  it('a live frame with no voltage measures nothing: old data stays old', async () => {
    const nowS = NOW_S();
    const computed = sohAt(0.97, nowS - 86400);
    const soh = { ...computed, q: { ...computed.q!, tier: 'estimated' as const, value: 95, lo: 90, hi: 99 } };
    withSummary({ soh, sohProvisional: null, lastSample: { epoch_s: nowS - 2 * 86400, volts: 12.62, amps: -0.03, temp_c: 18, soc: null } as any });
    fixtureStore.setState({ telemetry: fixtureTelemetry({ volts: null, amps: null }) });
    const tree = await render(W);
    expect(textById(tree, 'vehicle-connection-chip')).toBe('Live');
    expect(textById(tree, 'vehicle-status-updated')).toBe('Updated 2 days ago');
  });

  it('live, with no label on the monitor: "Live from the monitor", never its hardware ID', async () => {
    const tree = await render(W);
    const row = under(byId(tree, 'vehicle-connection'));
    expect(row).toContain('Live from the monitor');
    expect(row).not.toContain(FIX.deviceId);
  });

  /* ---------------------------------------------------------------- Technical details, closed */

  it('with the wear trend at the line, its summary is the wear heading verbatim, in watchText', async () => {
    const soh = sohAt(0.70, NOW_S() - 3600);
    withSummary({ soh, wear: { status: 'published', monthsLo: -1, monthsHi: 3, monthsMid: 1, atThresholdNow: true, segment: 'C' } as any });
    const tree = await render(W);
    const row = tree.root.findAll((n) => n.props?.testID === 'vehicle-technical-toggle' && typeof n.props?.summary === 'string')[0];
    expect(row.props.summary).toBe('May already be at the replacement threshold - no date can be given yet');
    expect(row.props.summaryColor).toBe(lightTheme.watchText);
  });
});

/* ------------------------------------------------------------------ once (width-independent behaviour) */

describe('no accidental disconnect (spec A.10)', () => {
  it('pressing every Pressable in the hero while live never disconnects; Disconnect does only after its destructive button', async () => {
    const disconnect = fixtureStore.getState().disconnectByUser as jest.Mock;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const tree = await render(390);
    expect(textById(tree, 'vehicle-connection-chip')).toBe('Live');
    const hero = composite(tree, 'vehicle-hero');
    const pressables = hero.findAll((n) => typeof n.props?.onPress === 'function');
    expect(pressables.length).toBeGreaterThan(0);
    for (const p of pressables) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { p.props.onPress(); });
    }
    await settle();
    expect(disconnect).not.toHaveBeenCalled();
    // The chip itself is text, not a button.
    expect(byId(tree, 'vehicle-connection-chip').props.accessibilityRole).toBe('text');
    // Disconnect: a confirmation first, nothing on Cancel, the disconnect on the destructive button.
    const button = tree.root.findAll((n) => n.props?.testID === 'vehicle-disconnect' && typeof n.props?.onPress === 'function')[0];
    await act(async () => { button.props.onPress(); });
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = alert.mock.calls[0] as [string, string, { text: string; style?: string; onPress?: () => void }[]];
    expect([title, body]).toEqual([DISCONNECT_TITLE, DISCONNECT_BODY]);
    expect(disconnect).not.toHaveBeenCalled();
    buttons.find((b) => b.style === 'cancel')?.onPress?.();
    expect(disconnect).not.toHaveBeenCalled();
    const destructive = buttons.find((b) => b.style === 'destructive')!;
    expect(destructive.text).toBe('Disconnect');
    await act(async () => { destructive.onPress!(); });
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('there is no Disconnect when this device does not hold the link', async () => {
    offline();
    const tree = await render(390);
    expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-disconnect')).toHaveLength(0);
  });
});

describe('connection errors (lastError) each have their row', () => {
  // The adapter-level reasons, true of every vehicle: they speak without any press.
  const cases: [string, string, string | null, string | null][] = [
    ['Bluetooth is turned off', 'Bluetooth is off', null, 'Turn on Bluetooth in Control Center to connect.'],
    ['Bluetooth permission denied', 'Bluetooth not allowed', 'Open Settings', 'BatteryBuddy needs Bluetooth to read the monitor.'],
    ['Bluetooth is not available on this device', 'No Bluetooth', null, "This device can't use Bluetooth, so it can't read the monitor."],
    ['', 'Not connected', 'Connect', null],
  ];
  /** Press this row's Connect, as the user does, so a generic failure is about this row's own attempt. */
  const pressConnect = async (tree: ReactTestRenderer) => {
    const connect = tree.root.findAll((n) => n.props?.testID === 'vehicle-connection-action' && typeof n.props?.onPress === 'function')[0];
    expect(connect.props.label).toBe('Connect');
    await act(async () => { connect.props.onPress(); });
    await settle();
  };

  it('a generic failure is said only after this row\'s own Connect: "Couldn\'t connect" with [Try again]', async () => {
    offline();
    fixtureStore.setState({ lastError: 'Connection timed out after 15 s' });
    const tree = await render(390);
    // lastError is store-wide: some other board's attempt set it, and nobody tried this monitor.
    expect(textById(tree, 'vehicle-connection-chip')).toBe('Not connected');
    expect(under(byId(tree, 'vehicle-connection'))).not.toContain('out of range');
    // The press alone is not a failure: while the attempt is queued, lastError is still the other board's.
    const connectTo = fixtureStore.getState().connectTo as jest.Mock;
    let fail: (e: Error) => void = () => {};
    connectTo.mockImplementation(() => new Promise((_ok, no) => { fail = no; }));
    await pressConnect(tree);
    expect(connectTo).toHaveBeenCalledTimes(1);
    expect(textById(tree, 'vehicle-connection-chip')).toBe('Not connected');
    // The attempt this row made failed (connectTo rejects and leaves lastError set): now the row says so.
    await act(async () => { fail(new Error('Connection timed out after 15 s')); });
    await settle();
    expect(textById(tree, 'vehicle-connection-chip')).toBe("Couldn't connect");
    expect(under(byId(tree, 'vehicle-connection'))).toContain('The monitor may be out of range, or connected to another phone or iPad.');
    const retry = tree.root.findAll((n) => n.props?.testID === 'vehicle-connection-action' && typeof n.props?.onPress === 'function')[0];
    expect(retry.props.label).toBe('Try again');
    expect(flat(textOf(tree.toJSON()))).not.toContain('Connection timed out after 15 s');
    await act(async () => { retry.props.onPress(); });
    expect(connectTo).toHaveBeenCalledTimes(2);
    await act(async () => { fail(new Error('Connection timed out after 15 s')); });
    await settle();
    expect(textById(tree, 'vehicle-connection-chip')).toBe("Couldn't connect");
    // A link forgets it: after it ends, another board's failure is not this monitor's.
    const { connection, activeDeviceId } = fixtureStore.getState();
    await act(async () => { fixtureStore.setState({ connection: { phase: 'ready' }, activeDeviceId: FIX.deviceId } as any); });
    expect(textById(tree, 'vehicle-connection-chip')).toBe('Live');
    await act(async () => { fixtureStore.setState({ connection, activeDeviceId, lastError: 'Connection timed out after 15 s' } as any); });
    expect(textById(tree, 'vehicle-connection-chip')).toBe('Not connected');
  });

  it('a lastError set with no press on this screen reads "Not connected" (another vehicle\'s failed attempt)', async () => {
    offline();
    fixtureStore.setState({ lastError: 'Connection timed out after 15 s' });
    const tree = await render(390);
    expect(textById(tree, 'vehicle-connection-chip')).toBe('Not connected');
    const button = tree.root.findAll((n) => n.props?.testID === 'vehicle-connection-action' && typeof n.props?.onPress === 'function')[0];
    expect(button.props.label).toBe('Connect');
  });

  it.each(cases)('lastError %j -> %s', async (err, chip, action, line) => {
    offline();
    fixtureStore.setState({ lastError: err || null });
    const tree = await render(390);
    expect(textById(tree, 'vehicle-connection-chip')).toBe(chip);
    const row = under(byId(tree, 'vehicle-connection'));
    if (line) expect(row).toContain(line);
    const button = tree.root.findAll((n) => n.props?.testID === 'vehicle-connection-action' && typeof n.props?.onPress === 'function')[0];
    if (action == null) { expect(button).toBeUndefined(); return; }
    expect(button.props.label).toBe(action);
    // The raw error is not printed (it goes to Developer Mode and Problems & events).
    if (err) expect(flat(textOf(tree.toJSON()))).not.toContain(err);
    const settings = require('../src/lib/permissions').openAppSettings as jest.Mock;
    const connectTo = fixtureStore.getState().connectTo as jest.Mock;
    await act(async () => { button.props.onPress(); });
    if (action === 'Open Settings') expect(settings).toHaveBeenCalled();
    else expect(connectTo).toHaveBeenCalled();
  });

  it('looking for the monitor: grey, with Stop (stopReconnecting, never a disconnect)', async () => {
    offline();
    fixtureStore.setState({ reconnecting: true, reconnectAttempts: 3 });
    const tree = await render(390);
    expect(textById(tree, 'vehicle-connection-chip')).toBe('Looking for the monitor…');
    const stop = tree.root.findAll((n) => n.props?.testID === 'vehicle-connection-action' && typeof n.props?.onPress === 'function')[0];
    expect(stop.props.label).toBe('Stop');
    await act(async () => { stop.props.onPress(); });
    expect(fixtureStore.getState().stopReconnecting).toHaveBeenCalled();
    expect(fixtureStore.getState().disconnectByUser).not.toHaveBeenCalled();
    // The attempt count is in Explain, not at Glance.
    expect(flat(textOf(tree.toJSON()))).not.toMatch(/attempt \d/);
    await press(tree, 'vehicle-gauge-details-toggle');
    // E54: the attempt count is in Why this status, one tap further.
    expect(flat(textOf(tree.toJSON()))).not.toMatch(/attempt \d/);
    await press(tree, 'vehicle-status-why-toggle');
    expect(flat(textOf(tree.toJSON()))).toContain('Looking for the monitor: attempt 4');
  });
});

/* ------------------------------------------------------------------ last: these write starts */

const startRow = (tree: ReactTestRenderer) =>
  tree.root.findAll((n) => n.props?.testID === 'vehicle-cranking-toggle' && typeof n.props?.summary === 'string')[0];

describe('a NO_START start whose isWeakCrank is false (spec C.3, at all five QA widths)', () => {
  beforeAll(async () => {
    const nowS = NOW_S();
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [{
      seq: 500, uptimeMs: 1, epochS: nowS - 60, vRest: 12.6, vMin: 10.9, iPeak: -420, iAtVmin: -410, durationMs: 1500,
      rInt: 0.004, ccaEst: 600, tempC: 18, sampleCount: 3500, flags: CFlag.TEMP_VALID | CFlag.NO_START, bucketMs: 0.256,
      prePoints: 40, vMax: 12.7, iMax: 0, tVminMs: 10, tIpeakMs: 10, tRecoverMs: null, tCatchMs: null,
    }] as any);
  });

  it.each(QA_WIDTHS)('at %i pt: reads "No start", never "Normal", in Last start and in its card', async (W) => {
    const weak = jest.spyOn(require('../src/domain/crankQuality'), 'isWeakCrank').mockReturnValue(false);
    const tree = await render(W);
    const row = startRow(tree);
    expect(row.props.summary).toMatch(/^No start · /);
    expect(row.props.summary).not.toContain('Normal');
    expect(row.props.summary).toContain('dipped to 10.90 V');
    expect(row.props.summaryColor).toBe(lightTheme.badText);
    await press(tree, 'vehicle-cranking-toggle');
    // The card asked isWeakCrank, which said "not weak": the verdict still reads the flag first.
    expect(weak).toHaveBeenCalled();
    const labels = tree.root.findAllByType(Pill).map((p) => p.props.label);
    expect(labels).toContain('No start');
    expect(labels).not.toContain('Normal');
    expect(flat(textOf(tree.toJSON()))).not.toMatch(/\bNormal\b/);
  });
});

describe('a partly recorded start the engine never caught (flags 0xd44e | NO_START), at all five QA widths', () => {
  beforeAll(async () => {
    const nowS = NOW_S();
    // Made-up figures; the flags say it (LOST_LOG2 class 13: the monitor missed most of the draw). Newer than #500.
    await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [{
      seq: 501, uptimeMs: 1, epochS: nowS - 30, vRest: 11.5, vMin: 11.4, iPeak: -150, iAtVmin: -150, durationMs: 600,
      rInt: 0.005, ccaEst: 600, tempC: 18, sampleCount: 2300, flags: 0xd44e | CFlag.NO_START, bucketMs: 0.256,
      prePoints: 300, vMax: 13.5, iMax: 0, tVminMs: -70, tIpeakMs: -70, tRecoverMs: 60, tCatchMs: null,
    }] as any);
  });

  it.each(QA_WIDTHS)('at %i pt: Last start says "Partly recorded · No start", in red, and the card shows both pills', async (W) => {
    const tree = await render(W);
    const row = startRow(tree);
    expect(row.props.summary).toMatch(/^Partly recorded · No start · /);
    // A partly recorded record's lowest voltage is not the start's dip.
    expect(row.props.summary).not.toContain('dipped to');
    expect(row.props.summaryColor).toBe(lightTheme.badText);
    await press(tree, 'vehicle-cranking-toggle');
    const labels = tree.root.findAllByType(Pill).map((p) => p.props.label);
    expect(labels).toEqual(expect.arrayContaining(['Partly recorded', 'No start']));
    expect(labels).not.toContain('Normal');
  });
});

/* ------------------------------------------------------------------ last of all: it writes estimator rows */

describe('a sharp resistance rise (RawFlag.RIN_JUMP): a calm line in the hero, the paragraph one tap away', () => {
  beforeAll(async () => {
    const { fakeRawState } = require('../test-utils/fakeTransport') as typeof import('../test-utils/fakeTransport');
    // ESTIMATORS_RAN | PARK_REST_IS_NET | RIN_JUMP, newer than every row the seed wrote (screens.smoke's withFlags).
    await DB.recordEstimatorState(FIX.deviceId, fakeRawState({ flags: 0x0b }), NOW_S() + 100_000);
  });

  it.each(QA_WIDTHS)('at %i pt', async (W) => {
    const tree = await render(W);
    const hero = composite(tree, 'vehicle-hero');
    // In the hero, under the status: no amber card (the delegated decision), and still on the default view (Chris,
    // 2026-11-04: a warning is not an explanation).
    const line = hero.findAll((n) => n.props?.testID === 'vehicle-rin-rise')[0];
    expect(line).toBeDefined();
    expect(under(line)).toContain('Sharp internal-resistance rise');
    expect(tree.root.findAll((n) => n.props?.testID === 'vehicle-warnings')).toHaveLength(0);
    expect(under(line)).not.toContain('more than 20% above');
    // The paragraph, word for word, behind a toggle openVehicleDisclosures opens (IS_TOGGLE).
    await press(tree, 'vehicle-rin-rise-about-toggle');
    expect(under(hero.findAll((n) => n.props?.testID === 'vehicle-rin-rise')[0]))
      .toContain("The last qualifying start measured internal resistance more than 20% above this battery's own baseline");
  });
});
