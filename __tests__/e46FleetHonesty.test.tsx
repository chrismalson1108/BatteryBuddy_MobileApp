/**
 * E46 P1b: the honesty invariants of My vehicles (CLAUDE.md's honesty rule; spec A.2.3, A.4.2, A.7, A.8.1, A.9 rows
 * 8-12b and 17), at every QA width. With one vehicle the card is the grid card at 390 / 744 / 834 and the wide card
 * (gauges) at 1032 / 1376, so every invariant is checked on both shapes.
 *
 *  - Uncertain health is never green: not the status, not the number, not the words. A Corolla-like provisional 80 %
 *    is status R12, which My Vehicles does not draw (E50, Chris 2026-12-03: no "Still learning" line there); its number
 *    is unknownText (not goodText), no pill, no edge bar, the line "early estimate", and never "Healthy".
 *  - A health figure past the Rough bar (10 measurable starts) says "early estimate" at Glance, never "10 of 3", and
 *    its tier is one tap away: "Withheld · {tier sentence}" under "How sure is this?". No health range anywhere (E21).
 *  - A charge figure past the Rough bar prints its range beside its number (E40) at all five widths.
 *  - No tier word at Glance; the tier is reachable after opening (E25). No "≈" anywhere (E15).
 *  - Good health and a full charge is green (R14); an info alert changes nothing; a warn alert makes it "Check soon".
 *  - The wide card's health words take the PILL's colour (A.8.2), never the number's: "Uncertain - have it tested" is
 *    never green.
 *  - VoiceOver hears every figure WITH its line: the charge's range or rest age, the health's "early estimate".
 *
 * SYNTHETIC summaries on the fixture store (the health figures are computeSoh over constructed starts, as screens.smoke
 * builds them); the real-row cases of the status model are batteryStatus.test.ts's.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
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
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __router: router,
    useLocalSearchParams: () => ({}),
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

import * as SE from '../src/domain/sohEstimation';
import { gaugeView } from '../src/domain/vehicleView';
import { fleetCardModel } from '../src/ui/fleet/VehicleCard';
import { layoutFor } from '../src/ui/layout';
import { healthColor, lightTheme as t, textOn } from '../src/ui/theme';
import { FIX, fixtureStore, resetFixture } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';
import { QA_WIDTHS, setWindow } from '../test-utils/window';
import type { VehicleSummary } from '../src/state/store';

const HEIGHT: Record<number, number> = { 390: 844, 744: 1133, 834: 1194, 1032: 1376, 1376: 1032 };
const NOW = () => Math.floor(Date.now() / 1000);

async function settle() {
  for (let i = 0; i < 6; i++) {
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
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
const flatText = (tree: ReactTestRenderer) => textOf(tree.toJSON()).replace(/\s+/g, ' ');
const flat = (s: unknown) => (StyleSheet.flatten(s as any) ?? {}) as Record<string, any>;
/** The host node with this testID (the composite carries the same props; the host is what is drawn). */
const host = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string');
const composite = (tree: ReactTestRenderer, id: string, has: string) =>
  tree.root.findAll((n) => n.props?.testID === id && typeof n.type !== 'string' && n.props?.[has] !== undefined);

/** One vehicle with `over`, rendered at w: { collapsed text, the tree, opened text (every fleet toggle pressed) }. */
async function cardAt(w: number, over: Partial<VehicleSummary>, extra: Record<string, unknown> = {}) {
  await unmountAll();
  const base = fixtureStore.getState().fleet[0] as VehicleSummary;
  fixtureStore.setState({ fleet: [{ ...base, ...over }], ...extra });
  setWindow(w, HEIGHT[w]);
  const F = require('../src/app/(tabs)/index').default;
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(React.createElement(F)); });
  mounted.add(tree!);
  await settle();
  const closed = flatText(tree!);
  const wide = layoutFor(w, HEIGHT[w]).sizeClass === 'expanded';
  expect(host(tree!, 'fleet-card')).toHaveLength(1);
  expect(host(tree!, 'fleet-card-wide-row')).toHaveLength(wide ? 1 : 0);
  return {
    tree: tree!, closed, wide,
    open: async () => { await openVehicleDisclosures(tree!); await settle(); return flatText(tree!); },
  };
}

/** A usable, full charge: a rest 15 h ago at 12.78 V, driven since. */
function fullCharge(): Partial<VehicleSummary> {
  const nowS = NOW();
  return {
    tempValid: true,
    lastSample: { epoch_s: nowS - 60, volts: 14.1, amps: 8, temp_c: 30, soc: null } as any,
    lastRest: { epochS: nowS - 15 * 3600, volts: 12.78, tempC: 21, tempValid: true, restedS: 12 * 3600, drivenSince: true, excluded: null } as any,
    chargeInputs: { stop: null, board: null, cal: null } as any,
  };
}

/** computeSoh over ten rested starts of a battery at LINEAR health h (screens.smoke's sohAt). h 0.6 is past the Rough bar. */
function sohAt(h: number, newestS: number): SE.SohResult {
  const r25 = SE.expectedNewResistance(FIX.ratedCca, 0) * (2 - h);
  const temps = [21, 30, 45, 60, 25];
  const cranks = Array.from({ length: 10 }, (_, i) => {
    const T = temps[i % temps.length];
    const r = r25 * SE.cdrTempFactor(T);
    return {
      seq: 900 - i, uptimeMs: 0, epochS: newestS - i * 86400, vRest: 12.65, vMin: 12.65 - 600 * r, iPeak: -600, iAtVmin: -600,
      durationMs: 900, rInt: r, ccaEst: 0, tempC: T, sampleCount: 4000, flags: 4, bucketMs: 0.256,
      prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      restClass: 'rested', captureRev: 3,
    } as any;
  });
  return SE.computeSoh({ cranks, ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: newestS + 60 });
}

/** The status line's headline colour, glyph and words. */
function statusOf(tree: ReactTestRenderer) {
  const head = host(tree, 'fleet-card-status-headline')[0];
  const glyph = tree.root.findAll((n) => n.props?.testID === 'fleet-card-status-glyph' && n.props?.name != null)[0];
  const detail = host(tree, 'fleet-card-status-detail')[0];
  return { color: flat(head.props.style).color, headline: textOf(head.props.children), glyph: glyph.props.name, detail: detail ? textOf(detail.props.children) : null };
}

/** The health figure as drawn: the number's text colour (grid) or the gauge's (wide), its fill, words and line. */
function healthOf(tree: ReactTestRenderer, wide: boolean) {
  const hint = host(tree, 'fleet-card-health-hint')[0];
  if (wide) {
    const g = composite(tree, 'fleet-card-health-gauge', 'size')[0];
    const words = host(tree, 'fleet-card-health-words')[0];
    return { text: g.props.label, fill: g.props.color, textColor: words ? flat(words.props.style).color : null, words: words ? textOf(words.props.children) : null, hint: hint ? textOf(hint.props.children) : null };
  }
  const fig = composite(tree, 'fleet-card-health', 'hint')[0];
  const num = host(tree, 'fleet-card-health-number')[0];
  return { text: textOf(num.props.children), fill: fig.props.color, textColor: flat(num.props.style).color, words: null, hint: hint ? textOf(hint.props.children) : null };
}

beforeEach(() => { resetFixture(); });
afterEach(async () => { await unmountAll(); setWindow(390, 844); });

const TIER_WORD = /\b(Confirmed|Estimated|Rough|Withheld)\b/;

describe.each(QA_WIDTHS.map((w) => [w]))('at %i pt', (w) => {
  it('a Corolla-like provisional 80 %: R12 drawn as no status line (E50), grey, no pill, no edge bar, "early estimate", never "Healthy"', async () => {
    const summary = {
      ...fullCharge(), soh: null,
      sohProvisional: { soh: 0.8, estimatedCca: 520, reason: 'only two rested starts so far' } as any,
    };
    const c = await cardAt(w, summary);
    // The status is still R12 (the vehicle screen draws it); My Vehicles does not (E50). The number's own line says it.
    const m = fleetCardModel(t, { ...(fixtureStore.getState().fleet[0] as VehicleSummary), ...summary } as VehicleSummary,
      { nowS: NOW(), alerts: [], alertsCheckedAtS: null });
    expect(m.status).toMatchObject({ rule: 'R12', tone: 'neutral', headline: 'Still learning this battery\'s health' });
    expect(m.showStatus).toBe(false);
    expect(host(c.tree, 'fleet-card-status-headline')).toHaveLength(0);
    expect(c.closed).not.toContain('Still learning');
    expect(c.closed).not.toContain('Early estimate only so far');
    const h = healthOf(c.tree, c.wide);
    expect(h.text).toBe('80%');
    // E24's colour by the number would be green; while health is Unknown it is grey (spec A.4.2), number and fill.
    expect(h.fill).toBe(t.unknown);
    expect(h.fill).not.toBe(t.good);
    if (!c.wide) expect(h.textColor).toBe(t.unknownText);
    expect(h.textColor).not.toBe(t.goodText);
    expect(h.hint).toBe('early estimate');
    if (c.wide) expect(h.words).toBe('Early estimate - too soon to call');
    expect(host(c.tree, 'fleet-card-health-pill')).toHaveLength(0);
    expect(host(c.tree, 'fleet-card-edge')).toHaveLength(0);
    expect(c.closed).not.toContain('Healthy');
    expect(c.closed).not.toContain('Unknown');
    expect(c.closed).not.toMatch(TIER_WORD);
    // Explain keeps "provisional" and the reason (A.9 row 11).
    const open = await c.open();
    expect(open).toContain('provisional · only two rested starts so far');
    expect(open).not.toContain('Healthy');
    expect(open).not.toContain('≈');
  });

  it('a health figure past the Rough bar with 10 measurable starts: "early estimate", never "10 of 3"; Withheld and its sentence one tap away; no range', async () => {
    const soh = sohAt(0.6, NOW() - 3600);
    const hv = gaugeView(soh.q);
    expect(soh.q?.tier).toBe('withheld');
    expect(hv.value01).not.toBeNull();
    expect(hv.range).toBeTruthy();
    expect(soh.cranksUsable).toBeGreaterThanOrEqual(3);
    const c = await cardAt(w, { ...fullCharge(), soh, sohProvisional: null });
    // R12 (still learning): no status line on My Vehicles (E50); the figure says "early estimate" below.
    expect(host(c.tree, 'fleet-card-status-headline')).toHaveLength(0);
    expect(c.closed).not.toContain('Still learning');
    expect(c.closed).not.toMatch(/\d+ of \d+ measurable/);
    expect(healthOf(c.tree, c.wide).hint).toBe('early estimate');
    expect(host(c.tree, 'fleet-card-health-pill')).toHaveLength(0);
    // No tier word at Glance (E25); no health range anywhere (E21).
    expect(c.closed).not.toMatch(TIER_WORD);
    expect(c.closed).not.toContain(hv.range!);
    const open = await c.open();
    expect(open).toContain(`Withheld · ${hv.tierSentence}`);
    expect(hv.tierSentence).toBe('An estimate: what a new battery reads has not been measured. Treat it as Rough or worse.');
    expect(open).not.toContain(hv.range!);
    expect(open).not.toContain('≈');
  });

  // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09, of "40–100% · last rest, 2 days ago" on this card: "I said get rid of
  // these"). This was "keeps its range beside its number (E40)" and pinned the range under the number and in VoiceOver's
  // label. The number and its age stay; the range moves into Details after "Withheld", as a wide health figure's did
  // in E21.
  it('a charge figure past the Rough bar shows its number and age with no range beside it; the range is in Details (E59)', async () => {
    const nowS = NOW();
    const base = fixtureStore.getState().fleet[0] as VehicleSummary;
    const c = await cardAt(w, {
      tempValid: true,
      socState: { ...base.socState!, anchored: false, soc: 0.5 },
      lastSample: { epoch_s: nowS - 300, volts: 12.61, amps: -0.097, temp_c: 21, soc: null } as any,
      chargeInputs: { stop: null, board: null, cal: null } as any,
    });
    const fig = c.wide
      ? composite(c.tree, 'fleet-card-charge-gauge', 'size')[0].props.label
      : textOf(host(c.tree, 'fleet-card-charge-number')[0].props.children);
    expect(fig).toMatch(/^\d+%$/);
    const hint = textOf(host(c.tree, 'fleet-card-charge-hint')[0].props.children);
    expect(hint).toMatch(/^estimate, reads high · /);
    expect(hint).not.toMatch(/\d+–\d+%/);
    // Directly under the number, in the same figure: its age, and no range anywhere on the closed card.
    expect(c.closed).toMatch(new RegExp(`State of charge ${fig}( [^ ]+){0,6} estimate, reads high`));
    expect(c.closed).not.toMatch(/\d+–\d+%/);
    expect(c.closed).not.toContain('Well charged');
    expect(c.closed).not.toContain('≈');
    // VoiceOver reads the card's label, not the captions inside it: the number and its age, and no range (A.2.3).
    const label = c.tree.root.findAll((n) => n.props?.testID === 'fleet-card-open' && typeof n.props?.onPress === 'function')[0]
      .props.accessibilityLabel as string;
    expect(label).toContain(`State of charge ${fig.replace('%', '')} percent, estimate, reads high`);
    expect(label).not.toMatch(/\d+–\d+ ?(%|percent)/);
    // One tap away: Details says Withheld and why, then the range.
    const open = await c.open();
    expect(open).toMatch(/State of charge Withheld · [^·]+? Range \d+–\d+%/);
  });

  it('good health and a full charge is green (R14) with the "Healthy" pill and the edge bar; an info alert changes nothing; a warn makes it "Check soon"', async () => {
    const soh = sohAt(1.0, NOW() - 3600);
    const over = { ...fullCharge(), soh, sohProvisional: null };
    const info = {
      id: 'al-info', vehicle_id: FIX.vehicleId, device_id: null, kind: 'agm_undercharge', severity: 'info', title: 'x: AGM battery not reaching full charge',
      body: 'b', created_at: NOW() - 600, acknowledged_at: null, snoozed_until: null, notified_at: null, resolved_at: null,
    };
    for (const alerts of [[], [info]]) {
      // eslint-disable-next-line no-await-in-loop
      const c = await cardAt(w, over, { alerts });
      const s = statusOf(c.tree);
      expect(s).toMatchObject({ headline: 'Battery looks healthy', glyph: 'check' });
      expect(s.color).toBe(t.goodText);
      const pill = host(c.tree, 'fleet-card-health-pill');
      expect(pill).toHaveLength(1);
      expect(textOf(pill[0].children)).toBe('Healthy');
      expect(host(c.tree, 'fleet-card-edge')).toHaveLength(1);
      expect(flat(host(c.tree, 'fleet-card-edge')[0].props.style).backgroundColor).toBe(t.good);
      expect(host(c.tree, 'home-alert-banner')).toHaveLength(0);
      // The exact label stays one tap away (A.9 row 17).
      expect(c.closed).not.toMatch(/State of health Good\b/);
      // eslint-disable-next-line no-await-in-loop
      expect(await c.open()).toMatch(/State of health Good\b/);
    }
    const warn = { ...info, id: 'al-warn', kind: 'rin_jump', severity: 'warn', title: `${FIX.vehicleName}: resistance jumped` };
    const c = await cardAt(w, over, { alerts: [warn] });
    const s = statusOf(c.tree);
    expect(s).toMatchObject({ headline: 'Check soon', glyph: 'triangle', detail: 'Resistance jumped' });
    expect(s.color).toBe(t.watchText);
    expect(host(c.tree, 'home-alert-banner')).toHaveLength(1);
  });

  it('VoiceOver: the card is one button, read as name, both figures and the age (no hidden status, E50), and opens the vehicle', async () => {
    const c = await cardAt(w, {
      ...fullCharge(), soh: null,
      sohProvisional: { soh: 0.8, estimatedCca: 520, reason: 'only two rested starts so far' } as any,
    });
    const open = c.tree.root.findAll((n) => n.props?.testID === 'fleet-card-open' && typeof n.props?.onPress === 'function')[0];
    expect(open.props.accessibilityRole).toBe('button');
    expect(open.props.accessibilityHint).toBe('Opens the vehicle');
    // Each figure WITH the line under it (CLAUDE.md's honesty rule): the label replaces the captions for VoiceOver, so a
    // 15-h-old rest is never spoken as a present charge, and a provisional health keeps "early estimate".
    // E50: R12 is not drawn on My Vehicles, so it is not spoken there either; "early estimate" still is.
    expect(open.props.accessibilityLabel).toMatch(new RegExp(
      `^${FIX.vehicleName}\\. State of charge \\d+ percent, last rest, 15 h ago, has been driven since\\. State of health 80 percent, early estimate\\. Updated .+\\.$`));
    expect(open.props.accessibilityLabel).not.toContain('Still learning');
    // "How sure is this?" is NOT inside it (a control nested in a Pressable cannot be reached by VoiceOver).
    expect(open.findAll((n) => n.props?.testID === 'fleet-card-details-toggle')).toHaveLength(0);
    await act(async () => { open.props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith(`/vehicle/${FIX.vehicleId}`);
  });

  it('VoiceOver: a 3-day-old rest is spoken with its age, as it is printed', async () => {
    const nowS = NOW();
    const c = await cardAt(w, {
      ...fullCharge(), soh: sohAt(1.0, nowS - 3600), sohProvisional: null,
      lastRest: { epochS: nowS - 3 * 86400, volts: 12.78, tempC: 21, tempValid: true, restedS: 12 * 3600, drivenSince: true, excluded: null } as any,
    });
    const hint = textOf(host(c.tree, 'fleet-card-charge-hint')[0].props.children);
    expect(hint).toContain('last rest, 3 days ago');
    const label = c.tree.root.findAll((n) => n.props?.testID === 'fleet-card-open' && typeof n.props?.onPress === 'function')[0]
      .props.accessibilityLabel as string;
    expect(label).toMatch(/State of charge \d+ percent, last rest, 3 days ago/);
  });
});

describe.each([[1032], [1376]])('the wide card at %i pt: the health words take the pill\'s colour (A.8.2)', (w) => {
  it.each([[0.75], [0.8], [0.7]])('health %f: words in textOn(healthColor(q)), never goodText', async (h) => {
    const soh = sohAt(h, NOW() - 3600);
    const c = await cardAt(w, { ...fullCharge(), soh, sohProvisional: null });
    expect(c.wide).toBe(true);
    const words = host(c.tree, 'fleet-card-health-words')[0];
    expect(words).toBeDefined();
    const color = flat(words.props.style).color;
    expect([h, color]).toEqual([h, textOn(t, healthColor(t, soh.q))]);
    expect(color).not.toBe(t.goodText);
  });
});

it('no health number: the plain reason, never "{n} of 3" at or past 3 (A.9 rows 8-10, 12)', async () => {
  const { noHealthWords } = require('../src/ui/fleet/VehicleCard');
  expect(noHealthWords(null)).toBe('No engine starts recorded yet');
  expect(noHealthWords({ cranksSeen: 0, cranksUsable: 0 })).toBe('No engine starts recorded yet');
  expect(noHealthWords({ cranksSeen: 1, cranksUsable: 0 })).toBe('1 engine start so far; none could be measured yet');
  expect(noHealthWords({ cranksSeen: 4, cranksUsable: 0 })).toBe('4 engine starts so far; none could be measured yet');
  expect(noHealthWords({ cranksSeen: 4, cranksUsable: 2 })).toBe(`2 of ${SE.MIN_CRANKS_FOR_A_BAND} measurable engine starts so far`);
  expect(noHealthWords({ cranksSeen: 9, cranksUsable: 8 })).toBe('Not certain enough for a number yet');
  expect(noHealthWords({ cranksSeen: 9, cranksUsable: SE.MIN_CRANKS_FOR_A_BAND })).toBe('Not certain enough for a number yet');
});
