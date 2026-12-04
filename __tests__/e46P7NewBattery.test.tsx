/**
 * E46 P7: a NEW battery that reads weaker than its rating is not "wearing", on any Glance surface.
 *
 * E45 (domain/alerts.ts newBatteryWording) words the health alert of a recent replacement graded on its rating as "check
 * the rating on the label", never "plan a replacement". The Alerts tab followed it; the status line (batteryStatus R8
 * and R10), the fleet pill and the health dial still said "Battery is wearing" / "Wearing". This builds the alert
 * through the REAL evaluateAlerts from a REAL computeSoh, puts that one row and that one summary on My vehicles, the
 * vehicle screen and the Alerts tab, and reads what each prints: open, then with the alert dismissed (the figure alone).
 *
 * ⚠️ NOTHING IS SOFTENED: the same rule, tone, glyph, colour, number and severity as any battery with that figure; only the
 * diagnosis in the words changes, and the controls (a first setup, a battery past NEW_BATTERY_DAYS, a battery graded on
 * a measured baseline) keep today's words, so the exception cannot spread.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(120_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null, isCloudConfigured: () => false, signOutCloud: async () => {}, ensureSession: async () => null,
}));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
jest.mock('expo-updates', () => ({ isEmbeddedLaunch: true, updateId: null, createdAt: null, useUpdates: () => ({ isUpdatePending: false }) }));
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __params: params,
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
import { evaluateAlerts, isNewBatteryRatedAlert, NEW_BATTERY_DAYS, type AlertContext, type Candidate } from '../src/domain/alerts';
import { batteryStatus, NEW_BATTERY_WHAT_TO_DO, type BatteryStatusInput, type StatusHealthLabel } from '../src/domain/batteryStatus';
import { cdrTempFactor, computeSoh, expectedNewResistance, type SohResult } from '../src/domain/sohEstimation';
import type { VehicleSummary } from '../src/state/store';
import { fleetCardModel } from '../src/ui/fleet/VehicleCard';
import { newBatteryDialWords, newBatteryLabelWords, newBatteryOnRating } from '../src/ui/statusWords';
import { lightTheme } from '../src/ui/theme';
import { FIX, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';

const NOW = Math.floor(Date.now() / 1000);
/** What no Glance surface may say about this battery. */
const WEAR = /wearing|worn|replace it|plan to replace|plan a replacement|replace the battery|may need replacing/i;

/** Ten rested starts, newest an hour ago, of a battery whose linear health (2 - R/R_new) is `h`. */
const cranks = (h: number) => {
  const r25 = expectedNewResistance(FIX.ratedCca, 0) * (2 - h);
  return Array.from({ length: 10 }, (_, i) => {
    const T = [21, 30, 45, 60, 25][i % 5];
    const r = r25 * cdrTempFactor(T);
    return {
      seq: 900 - i, uptimeMs: 0, epochS: NOW - 3600 - i * 86400, vRest: 12.65, vMin: 12.65 - 600 * r, iPeak: -600, iAtVmin: -600,
      durationMs: 900, rInt: r, ccaEst: 0, tempC: T, sampleCount: 4000, flags: 4, bucketMs: 0.256, prePoints: 250, vMax: null,
      iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, restClass: 'rested', captureRev: 3,
    } as any;
  });
};
const sohAt = (h: number, over: Record<string, unknown> = {}): SohResult =>
  computeSoh({ cranks: cranks(h), ratedCca: FIX.ratedCca, chemistry: 0, ...over } as any);

/**
 * The same result with its health interval narrow enough to publish (batteryStatus.test.ts fixture 3's way). On the rated
 * basis the reference's own width usually withholds the figure (E12), so computeSoh's own q is the other case below.
 */
const published = (s: SohResult, half = 0.03): SohResult =>
  ({ ...s, q: { ...s.q!, tier: 'estimated', value: s.soh * 100, lo: (s.soh - half) * 100, hi: (s.soh + half) * 100 } as SohResult['q'] });

const base = () => (fixtureStore.getState().fleet as VehicleSummary[])[0];
/** The fixture car with a battery fitted `days` ago and this health; `replaced` as the fleet refresh decides it. */
const car = (soh: SohResult, days = 14, replaced = true): VehicleSummary => ({
  ...base(), soh, sohProvisional: null,
  battery: { ...base().battery!, installed_at: NOW - days * 86400 },
  lastSample: { epoch_s: NOW - 600, volts: 12.7, amps: -0.03, temp_c: 20, soc: null } as any,
  ...(replaced ? { batteryReplaced: true as const } : {}),
});
/** The alert pass's context for that summary (store.ts runAlertPass), and the health alert it raises. */
const raised = (s: VehicleSummary): Candidate => {
  const ctx: AlertContext = {
    vehicleName: s.vehicle.name, telemetry: null, socState: null, soh: s.soh, recentCranks: [], installedAt: s.battery!.installed_at,
    lastSeenAt: NOW, now: NOW, replacedRecently: s.batteryReplaced === true, ratedCca: s.battery!.rated_cca, chemistry: s.battery!.chemistry,
  };
  const c = evaluateAlerts(ctx).find((x) => x.kind === 'soh_watch' || x.kind === 'soh_replace');
  expect(c).toBeDefined();
  return c!;
};
const rowOf = (c: Candidate, over: Partial<DB.AlertRow> = {}): DB.AlertRow => ({
  id: 'nb1', vehicle_id: FIX.vehicleId, device_id: FIX.deviceId, kind: c.kind, severity: c.severity, title: c.title, body: c.body,
  created_at: NOW - 1800, acknowledged_at: null, snoozed_until: null, notified_at: null, resolved_at: null, ...over,
}) as DB.AlertRow;

const textOf = (n: any): string => (n == null || typeof n === 'boolean' ? '' : typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join(' ') : textOf(n.children ?? null));
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');
let tree: ReactTestRenderer | null = null;
async function mount(route: string, params: Record<string, string> = {}): Promise<ReactTestRenderer> {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  require('expo-router').__params.current = params;
  const S = require(route).default;
  await act(async () => { tree = TestRenderer.create(<S />); });
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
  return tree!;
}
const byId = (r: ReactTestRenderer, id: string) => {
  const n = r.root.findAll((x) => typeof x.type === 'string' && x.props?.testID === id)[0];
  return n ? textOf((function ser(x: any): any { return typeof x === 'string' ? x : x.children.map(ser); })(n)).replace(/\s+/g, ' ').trim() : null;
};

beforeAll(async () => {
  for (const m of ['../src/app/(tabs)/index', '../src/app/(tabs)/alerts', '../src/app/vehicle/[id]']) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);
beforeEach(() => { resetFixture(); });
afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
  jest.restoreAllMocks();
});
afterAll(() => { jest.useRealTimers(); });

describe('the status line, the fleet card and the Alerts tab agree, from the alert evaluateAlerts raises', () => {
  it.each([
    ['soh_watch', 'published', 0.6, 'New battery reads weaker than its rating', 'warn', 'Check soon', 'watch'],
    ['soh_replace', 'published', 0.3, 'New battery reads far weaker than its rating', 'critical', 'Needs attention now', 'bad'],
    ['soh_watch', 'wide', 0.6, 'New battery reads weaker than its rating', 'warn', 'Check soon', 'watch'],
    ['soh_replace', 'wide', 0.3, 'New battery reads far weaker than its rating', 'critical', 'Needs attention now', 'bad'],
  ] as const)('%s, the figure %s', async (kind, width, h, title, severity, headline, tone) => {
    const s = car(width === 'published' ? published(sohAt(h)) : sohAt(h));
    expect([s.soh!.basis, s.soh!.q!.tier]).toEqual(['rated', width === 'published' ? 'estimated' : 'withheld']);
    const c = raised(s);
    expect([c.kind, c.severity]).toEqual([kind, severity]);
    expect(c.title).toBe(`${FIX.vehicleName}: ${title.charAt(0).toLowerCase()}${title.slice(1)}`);
    const row = rowOf(c);
    const show = async (rows: DB.AlertRow[]) => {
      if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
      fixtureStore.setState({ fleet: [s], alerts: rows, connection: { phase: 'idle' }, activeDeviceId: null, telemetry: null, liveSoc: null });
      jest.spyOn(DB, 'listAlerts').mockImplementation(async () => rows);
    };

    // Open: the alert decides the status (R8 / R3).
    await show([row]);
    const detail = `${title}. Check the rating on its label.`;
    const fleetOpen = fleetCardModel(lightTheme, s, { nowS: NOW, alerts: [row], alertsCheckedAtS: null });
    expect(fleetOpen.status).toMatchObject({ rule: kind === 'soh_watch' ? 'R8' : 'R3', tone, headline, detail });
    const home = flat(await mount('../src/app/(tabs)/index'));
    expect(home).toContain(detail);
    expect(home).not.toMatch(WEAR);
    const v = await mount('../src/app/vehicle/[id]', { id: FIX.vehicleId });
    expect([byId(v, 'vehicle-status-headline'), byId(v, 'vehicle-status-detail')]).toEqual([headline, detail]);
    expect(byId(v, 'gauge-health-words')).toMatch(width === 'published' ? /weaker than rated - check its label$/i : /^Weaker than rated - check its label \(early estimate\)$/);
    expect(byId(v, 'vehicle-hero')).not.toMatch(WEAR);
    const tab = await mount('../src/app/(tabs)/alerts');
    expect(byId(tab, 'alerts-nb1')).toContain(title);
    expect(byId(tab, 'alerts-nb1')).toContain(NEW_BATTERY_WHAT_TO_DO);
    expect(byId(tab, 'alerts-nb1')).not.toMatch(WEAR);

    // Dismissed ("Got it"): the figure alone decides. Published (R10 / R4), it still says to check the label; withheld for
    // width, the status is R12 as for any battery, and the dial's words carry the label check.
    await show([]);
    const fleetAck = fleetCardModel(lightTheme, s, { nowS: NOW, alerts: [], alertsCheckedAtS: null });
    const alone = width === 'published'
      ? { rule: kind === 'soh_watch' ? 'R10' : 'R4', tone, headline: title, detail: NEW_BATTERY_WHAT_TO_DO }
      : { rule: 'R12', tone: 'neutral', headline: 'Still learning this battery\'s health', detail: 'Early estimate only so far' };
    expect(fleetAck.status).toMatchObject(alone);
    expect(fleetAck.pill).toBe(width === 'wide' ? null : kind === 'soh_watch' ? 'Weaker than rated' : 'Far weaker than rated');
    expect(fleetAck.health.words).toMatch(/weaker than rated - check its label/i);
    const homeAck = flat(await mount('../src/app/(tabs)/index'));
    // E50 (Chris, 2026-12-03): My Vehicles draws no R12 ("Still learning") line; the figure's own "early estimate"
    // stays. R10 / R4 are drawn there as before; the vehicle screen draws every status (below).
    expect(fleetAck.showStatus).toBe(alone.rule !== 'R12');
    if (fleetAck.showStatus) expect(homeAck).toContain(alone.detail);
    else {
      expect(homeAck).not.toContain(alone.headline);
      expect(homeAck).not.toContain(alone.detail);
      expect(homeAck).toContain('early estimate');
    }
    expect(homeAck).not.toMatch(WEAR);
    const vAck = await mount('../src/app/vehicle/[id]', { id: FIX.vehicleId });
    expect([byId(vAck, 'vehicle-status-headline'), byId(vAck, 'vehicle-status-detail')]).toEqual([alone.headline, alone.detail]);
    expect(byId(vAck, 'vehicle-hero')).not.toMatch(WEAR);

    // ⚠️ ONLY THE WORDS: the number, its colours, the tone, the glyph and the exact label (Explain) are the ordinary ones.
    const ordinary = fleetCardModel(lightTheme, car(s.soh!, 14, false), { nowS: NOW, alerts: [], alertsCheckedAtS: null });
    for (const k of ['rule', 'tone', 'glyph'] as const) expect(fleetAck.status[k]).toBe(ordinary.status[k]);
    expect([fleetAck.verdict, fleetAck.verdictColor, fleetAck.health.text, fleetAck.health.color, fleetAck.health.wordsColor, fleetAck.health.hint])
      .toEqual([ordinary.verdict, ordinary.verdictColor, ordinary.health.text, ordinary.health.color, ordinary.health.wordsColor, ordinary.health.hint]);
    if (width === 'published') expect(fleetAck.status.why[0]).toContain(`(${ordinary.verdict})`);
  });

  it.each([
    ['a first setup (no predecessor)', () => car(published(sohAt(0.6)), 14, false)],
    ['a battery past NEW_BATTERY_DAYS', () => car(published(sohAt(0.6)), NEW_BATTERY_DAYS + 1)],
    ['a battery graded on its own measured baseline', () => car(published(sohAt(0.6, { baselineResistance: expectedNewResistance(FIX.ratedCca, 0) })))],
  ])('%s keeps "wearing": the exception is only for a new battery on its rating', (_n, make) => {
    const s = make();
    const c = raised(s);
    expect(isNewBatteryRatedAlert(c)).toBe(false);
    expect(newBatteryOnRating(s, NOW)).toBe(false);
    const open = fleetCardModel(lightTheme, s, { nowS: NOW, alerts: [rowOf(c)], alertsCheckedAtS: null });
    expect(open.status).toMatchObject({ rule: 'R8', detail: 'Battery is wearing' });
    const alone = fleetCardModel(lightTheme, s, { nowS: NOW, alerts: [], alertsCheckedAtS: null });
    expect(alone.status).toMatchObject({ rule: 'R10', headline: 'Battery is wearing' });
    expect(alone.pill).toBe('Wearing');
  });
});

describe('batteryStatus with newBatteryRated', () => {
  const LABELS: readonly StatusHealthLabel[] = ['Good', 'At watch line', 'Watch', 'At replace line', 'Watch or replace - undetermined', 'Replace', 'Unknown'];
  const input = (over: Partial<BatteryStatusInput>): BatteryStatusInput => ({
    nowS: NOW, vehicleId: 'v', vehicleName: 'Car', movedBoardText: null, alerts: [], alertsCheckedAtS: null, healthLabel: 'Good',
    healthToneIfLabelled: 'good', healthWordsForR1: null, healthAsOfS: NOW - 3600, provisional: false, healthWithheld: false, healthWide: false,
    cranksSeen: 40, cranksUsable: 30, charge01: 0.9, chargeWide: false, chargeFromRest: false, chargeAgeHint: null, updatedAtS: NOW - 300, ...over,
  });
  it('never moves the rule, the tone or the glyph, for any label and charge; a wear label names the label check', () => {
    for (const healthLabel of LABELS) {
      for (const charge01 of [0.9, 0.2, null]) {
        const a = batteryStatus(input({ healthLabel, charge01 }));
        const b = batteryStatus(input({ healthLabel, charge01, newBatteryRated: true }));
        expect([b.rule, b.tone, b.glyph, b.why]).toEqual([a.rule, a.tone, a.glyph, a.why]);
        expect(`${b.headline} ${b.detail}`).not.toMatch(WEAR);
        // Good and Unknown say nothing about wear, so they are word for word the same.
        if (healthLabel === 'Good' || healthLabel === 'Unknown') expect(b).toEqual(a);
        else if (['R4', 'R5', 'R6', 'R10', 'R11'].includes(b.rule)) expect(b.detail).toBe(NEW_BATTERY_WHAT_TO_DO);
      }
    }
  });
  it('the pill and the dial: no wear word, no "Healthy" below Good, "may" where the interval reaches the next zone', () => {
    expect(LABELS.map((l) => newBatteryLabelWords(l))).toEqual([
      null, 'May be weaker than rated', 'Weaker than rated', 'May be far weaker than rated', 'Uncertain', 'Far weaker than rated', null,
    ]);
    for (const l of LABELS) {
      for (const p of [0.3, 0.6, 0.8, null]) {
        const w = newBatteryDialWords(l, p, true) ?? '';
        if (l !== 'Good') expect(w).not.toMatch(/Healthy/);
        if (l !== 'Good') expect(w).not.toMatch(WEAR);
      }
    }
    expect(newBatteryDialWords('Unknown', 0.6, true)).toBe('Weaker than rated - check its label (early estimate)');
    expect(newBatteryDialWords('Unknown', 0.8, true)).toBe('Early estimate - too soon to call');
  });
});
