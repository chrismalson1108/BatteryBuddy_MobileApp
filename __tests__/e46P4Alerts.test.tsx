/**
 * E46 P4 (spec A.8.7, C.6): the Alerts tab.
 *
 * Pins: groups by vehicle in fleet order; severity words; a condition raised more than once is one card showing its
 * MOST SEVERE row ("and N earlier"); rows outside the fleet go under a closed "Other vehicles (n)" that names its worst
 * severity; a "What to do" line for every AlertKind; Details closed for every kind (alerts-{id}-body-toggle) with the
 * domain title as its first line and the body unchanged; two skeleton cards until the first load; the empty state's
 * words (rows 49, 49a) with "Last checked" from useNowS; pull to refresh; the buttons side by side from a 480-pt
 * reading width; the dismissed view. Synthetic rows through a DB.listAlerts spy, on the store fixture.
 */
import React from 'react';
import { RefreshControl, StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(60_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('expo-router', () => {
  const R = require('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return { __router: router, useRouter: () => router, useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]) };
});

import * as DB from '../src/db';
import type { AlertKind } from '../src/domain/alerts';
import { SEVERITY_WORDS, WHAT_TO_DO, WHAT_TO_DO_FALLBACK } from '../src/ui/alertDisplay';
import { MEASURE } from '../src/ui/layout';
import { lightTheme } from '../src/ui/theme';
import { FIX, fixtureStore, resetFixture } from '../test-utils/storeFixture';
import { openVehicleDisclosures, vehicleToggle } from '../test-utils/vehicleDisclosures';
import { setWindow } from '../test-utils/window';

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;

let seq = 0;
function row(over: Partial<DB.AlertRow> & { kind: string; severity: DB.AlertRow['severity'] }): DB.AlertRow {
  seq += 1;
  return {
    id: `a${seq}`, vehicle_id: FIX.vehicleId, device_id: FIX.deviceId, title: `${FIX.vehicleName}: title ${seq}`,
    body: `Body ${seq}.`, created_at: NOW - seq * 60, acknowledged_at: null, snoozed_until: null, notified_at: null,
    resolved_at: null, ...over,
  } as unknown as DB.AlertRow;
}

async function settle() {
  for (let i = 0; i < 6; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
const texts = (r: ReactTestRenderer) => r.root.findAll((n) => typeof n.props?.children === 'string' && typeof n.type === 'string')
  .map((n) => n.props.children as string);
const byID = (r: ReactTestRenderer, id: string) => r.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string');
/** The strings under a node, in order. */
const textsIn = (node: TestRenderer.ReactTestInstance) => node.findAll((n) => typeof n.props?.children === 'string' && typeof n.type === 'string')
  .map((n) => n.props.children as string);

const OTHER = { vehicle: { ...fixtureStore.getState().fleet[0].vehicle, id: 'veh-2', name: 'Second car' } };

let tree: ReactTestRenderer | null = null;
async function mount(rows: DB.AlertRow[]): Promise<ReactTestRenderer> {
  jest.spyOn(DB, 'listAlerts').mockImplementation(async (all?: boolean) => (all ? rows : rows.filter((a) => a.acknowledged_at == null)));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Screen = require('../src/app/(tabs)/alerts').default;
  await act(async () => { tree = TestRenderer.create(<Screen />); });
  await settle();
  return tree!;
}

beforeAll(() => { require('../src/app/(tabs)/alerts'); }, 60_000);
beforeEach(() => { resetFixture(); seq = 0; });
afterEach(async () => {
  if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); }
  jest.restoreAllMocks();
});

describe('Alerts: groups, words and the collapse', () => {
  it('groups by vehicle in fleet order, most severe first, with the severity words; the domain title is only under Details', async () => {
    const base = fixtureStore.getState().fleet[0];
    // Fleet order: the fixture's Falcon, then the second car.
    fixtureStore.setState({ fleet: [base, { ...base, vehicle: OTHER.vehicle }] });
    const r = await mount([
      row({ vehicle_id: 'veh-2', kind: 'soc_low', severity: 'warn', title: 'Second car: charge is low' }),
      row({ kind: 'agm_undercharge', severity: 'info', title: `${FIX.vehicleName}: AGM battery not reaching full charge` }),
      row({ kind: 'soh_watch', severity: 'warn', title: `${FIX.vehicleName}: battery is weakening` }),
      row({ kind: 'no_start', severity: 'critical', title: `${FIX.vehicleName}: the engine did not start` }),
    ]);
    const all = texts(r);
    // Section headers in fleet order.
    expect(all.indexOf(FIX.vehicleName)).toBeGreaterThanOrEqual(0);
    expect(all.indexOf(FIX.vehicleName)).toBeLessThan(all.indexOf('Second car'));
    // Within the Falcon: critical, warn, info.
    const headlines = ['The engine did not start', 'Battery is wearing', 'AGM battery not reaching full charge'];
    const at = headlines.map((h) => all.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // soh_watch reads GLANCE_TITLE ("Battery is wearing"), never the domain's "weakening", at Glance.
    expect(all.some((t) => /weakening/.test(t))).toBe(false);
    // Severity words, not the raw severity.
    for (const w of [SEVERITY_WORDS.critical, SEVERITY_WORDS.warn, SEVERITY_WORDS.info]) expect(all).toContain(w);
    expect(all).not.toContain('critical');
    expect(all).not.toContain('warn');
    expect(all).not.toContain('info');
    // The domain titles and bodies are not on the closed screen ...
    expect(all).not.toContain(`${FIX.vehicleName}: battery is weakening`);
    expect(all).not.toContain('Body 3.');
    // ... and are, opened: the title verbatim first, then the body.
    await openVehicleDisclosures(r);
    const opened = texts(r);
    expect(opened).toContain(`${FIX.vehicleName}: battery is weakening`);
    expect(opened).toContain('Second car: charge is low');
    const card = byID(r, 'alerts-a3')[0];
    const inCard = textsIn(card);
    expect(inCard.indexOf(`${FIX.vehicleName}: battery is weakening`)).toBeLessThan(inCard.indexOf('Body 3.'));
    expect(inCard.indexOf('Details')).toBeLessThan(inCard.indexOf(`${FIX.vehicleName}: battery is weakening`));
  });

  it('a condition raised more than once is ONE card showing its most severe row, captioned with the others', async () => {
    const r = await mount([
      // Older critical, newer warn, of the same vehicle and kind: the critical stands for it.
      row({ id: 'crit', kind: 'alternator_fault', severity: 'critical', title: 'Charging: critical', created_at: NOW - 2 * DAY }),
      row({ id: 'warn', kind: 'alternator_fault', severity: 'warn', title: 'Charging: warn', created_at: NOW - DAY }),
      // Two warns of another kind: the newer one stands, the older is "earlier".
      row({ id: 'r-new', kind: 'rin_jump', severity: 'warn', title: 'Rin: new', created_at: NOW - 3600 }),
      row({ id: 'r-old', kind: 'rin_jump', severity: 'warn', title: 'Rin: old', created_at: NOW - 3 * DAY }),
    ]);
    expect(byID(r, 'alerts-crit')).toHaveLength(1);
    expect(byID(r, 'alerts-warn')).toHaveLength(0);
    expect(byID(r, 'alerts-r-new')).toHaveLength(1);
    expect(byID(r, 'alerts-r-old')).toHaveLength(0);
    // The newer, milder repeat is not called "earlier".
    expect(textsIn(byID(r, 'alerts-crit-when')[0]).join('')).toMatch(/ · and 1 more$/);
    expect(textsIn(byID(r, 'alerts-r-new-when')[0]).join('')).toMatch(/ · and 1 earlier$/);
    expect(textsIn(byID(r, 'alerts-crit')[0])).toContain(SEVERITY_WORDS.critical);
    await openVehicleDisclosures(r);
    const opened = texts(r);
    expect(opened).toContain('Charging: critical');
    expect(opened).not.toContain('Charging: warn');
    expect(opened).not.toContain('Rin: old');
  });

  it('rows outside the fleet: a closed "Other vehicles (n)" that names its worst severity in its tone', async () => {
    const r = await mount([
      row({ id: 'o1', vehicle_id: null, kind: 'device_silent', severity: 'info', title: 'Monitor silent' }),
      row({ id: 'o2', vehicle_id: 'gone', kind: 'soh_replace', severity: 'critical', title: 'Gone car: replace the battery' }),
      row({ id: 'f1', kind: 'soc_low', severity: 'warn', title: `${FIX.vehicleName}: charge is low` }),
    ]);
    // In the open view only the unassigned row is listed (domain/openAlerts); the out-of-fleet one is "not shown".
    const toggle = vehicleToggle(r, 'alerts-other-toggle');
    expect(toggle).toBeDefined();
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    let all = texts(r);
    expect(all).toContain('Other vehicles (1)');
    expect(all).toContain('1 note');
    expect(byID(r, 'alerts-o1')).toHaveLength(0);
    // The fleet's group comes first.
    expect(all.indexOf(FIX.vehicleName)).toBeLessThan(all.indexOf('Other vehicles (1)'));
    await act(async () => { r.root.findAll((n) => n.props?.label === 'Show alerts you\'ve dismissed' && typeof n.props?.onPress === 'function')[0].props.onPress(); });
    await settle();
    all = texts(r);
    expect(all).toContain('Other vehicles (2)');
    expect(all).toContain('1 needs attention');
    const summary = byID(r, 'alerts-other-summary')[0];
    expect(StyleSheet.flatten(summary.props.style).color).toBe(lightTheme.badText);
    await openVehicleDisclosures(r);
    all = texts(r);
    expect(all).toContain('Gone car: replace the battery');
    expect(all).toContain('Monitor silent');
    expect(all).not.toContain('Unknown vehicle');
    expect(all).toContain('No vehicle');
  });

  it('every AlertKind has a What to do line and a closed Details whose first line is the domain title', async () => {
    const kinds = Object.keys(WHAT_TO_DO) as AlertKind[];
    // E52: 17 - parasitic_drain is retired (alertKinds.ts RETIRED_ALERT_KINDS) and has no line.
    expect(kinds.length).toBeGreaterThanOrEqual(17);
    expect(kinds as string[]).not.toContain('parasitic_drain');
    const rows = [...kinds, 'a_kind_added_later'].map((kind, i) => row({
      id: `k${i}`, kind, severity: 'info', title: `${FIX.vehicleName}: domain title for ${kind}`, body: `Body for ${kind}.`,
    }));
    const r = await mount(rows);
    rows.forEach((a) => {
      const card = byID(r, `alerts-${a.id}`)[0];
      expect(card).toBeDefined();
      const inCard = textsIn(card);
      const line = (WHAT_TO_DO as Record<string, string>)[a.kind] ?? WHAT_TO_DO_FALLBACK;
      expect(inCard).toContain(line);
      // Closed by default, for every kind.
      const toggle = vehicleToggle(r, `alerts-${a.id}-body-toggle`);
      expect(toggle.props.accessibilityState).toEqual({ expanded: false });
      expect(inCard).not.toContain(`Body for ${a.kind}.`);
      expect(inCard).not.toContain(a.title);
    });
    await openVehicleDisclosures(r);
    rows.forEach((a) => {
      const inCard = textsIn(byID(r, `alerts-${a.id}`)[0]);
      const i = inCard.indexOf('Details');
      expect(inCard[i + 1]).toBe(a.title);
      expect(inCard[i + 2]).toBe(`Body for ${a.kind}.`);
    });
  });
});

describe('Alerts: loading, empty, refresh, buttons', () => {
  it('two skeleton cards until the first load resolves, never "No open alerts" before it', async () => {
    let release!: (v: DB.AlertRow[]) => void;
    jest.spyOn(DB, 'listAlerts').mockImplementation(() => new Promise((res) => { release = res; }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Screen = require('../src/app/(tabs)/alerts').default;
    await act(async () => { tree = TestRenderer.create(<Screen />); });
    await settle();
    expect(byID(tree!, 'alerts-loading')).toHaveLength(1);
    expect(byID(tree!, 'alerts-loading')[0].children.length).toBe(2);
    expect(texts(tree!)).not.toContain('No open alerts');
    await act(async () => { release([]); });
    await settle();
    expect(byID(tree!, 'alerts-loading')).toHaveLength(0);
    expect(texts(tree!)).toContain('No open alerts');
  });

  it('the empty state: row 49 before any check; row 49a with fmtAgo after one', async () => {
    let r = await mount([]);
    let body = texts(r).join(' ');
    expect(body).toContain('No open alerts');
    expect(body).toContain('Not checked yet since the app opened. Alerts are checked after the app talks to a monitor, so an empty list doesn\'t mean every battery is fine. Each vehicle\'s screen shows its latest figures.');
    expect(body).not.toContain('clean bill of health');
    await act(async () => { tree!.unmount(); });
    tree = null;
    fixtureStore.setState({ alertsCheckedAt: Date.now() - 29 * 60_000 });
    r = await mount([]);
    body = texts(r).join(' ');
    expect(body).toContain('Last checked 29 min ago, on the data held on this device then.');
    expect(body).not.toContain('this phone');
  });

  it('pull to refresh: the screen\'s load, then refreshFleet', async () => {
    const r = await mount([row({ kind: 'soc_low', severity: 'warn' })]);
    const calls = (DB.listAlerts as jest.Mock).mock.calls.length;
    const order: string[] = [];
    (DB.listAlerts as jest.Mock).mockImplementation(async () => { order.push('load'); return []; });
    await act(async () => { fixtureStore.setState({ refreshFleet: jest.fn(async () => { order.push('fleet'); }) }); });
    const rc = r.root.findAll((n) => n.type === RefreshControl)[0];
    expect(rc).toBeDefined();
    await act(async () => { rc.props.onRefresh(); });
    await settle();
    expect((DB.listAlerts as jest.Mock).mock.calls.length).toBe(calls + 1);
    expect(order).toEqual(['load', 'fleet']);
  });

  it('Got it / Snooze / Open vehicle: each at least 44 pt, stacked at 390, side by side from a 480-pt reading width', async () => {
    let r = await mount([row({ id: 'b1', kind: 'soc_low', severity: 'warn' })]);
    const check = (sideBySide: boolean) => {
      const actions = byID(r, 'alerts-b1-actions')[0];
      expect(StyleSheet.flatten(actions.props.style).flexDirection ?? 'column').toBe(sideBySide ? 'row' : 'column');
      const buttons = actions.findAll((n) => ['Got it', 'Snooze', 'Open vehicle'].includes(n.props?.label) && typeof n.props?.onPress === 'function');
      expect(buttons.map((b) => b.props.label)).toEqual(['Got it', 'Snooze', 'Open vehicle']);
      for (const b of buttons) {
        const p = b.findAll((n) => n.props?.accessibilityRole === 'button' && typeof n.props?.style === 'function')[0];
        expect(StyleSheet.flatten(p.props.style({ pressed: false })).minHeight).toBeGreaterThanOrEqual(44);
      }
    };
    check(false);
    await act(async () => { tree!.unmount(); });
    tree = null;
    setWindow(744, 1133);
    r = await mount([row({ id: 'b1', kind: 'soc_low', severity: 'warn' })]);
    check(true);
    // Open vehicle pushes the vehicle.
    await act(async () => { r.root.findAll((n) => n.props?.label === 'Open vehicle' && typeof n.props?.onPress === 'function')[0].props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith(`/vehicle/${FIX.vehicleId}`);
  });

  it('prose is capped at the reading measure', async () => {
    setWindow(1032, 1376);
    const r = await mount([row({ id: 'p1', kind: 'agm_undercharge', severity: 'info' })]);
    const line = r.root.findAll((n) => n.props?.children === WHAT_TO_DO.agm_undercharge && typeof n.type !== 'string')[0];
    expect(StyleSheet.flatten(line.props.style).maxWidth).toBeLessThanOrEqual(MEASURE);
  });
});

describe('Alerts: review fixes', () => {
  it('a failed first read says so with Try again, never skeletons forever and never "No open alerts"', async () => {
    const spy = jest.spyOn(DB, 'listAlerts').mockRejectedValue(new Error('disk I/O error'));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Screen = require('../src/app/(tabs)/alerts').default;
    await act(async () => { tree = TestRenderer.create(<Screen />); });
    await settle();
    expect(byID(tree!, 'alerts-loading')).toHaveLength(0);
    expect(byID(tree!, 'alerts-failed')).toHaveLength(1);
    const all = texts(tree!);
    expect(all).toContain('Couldn\'t read the alerts on this device.');
    expect(all).not.toContain('No open alerts');
    expect(all).not.toContain('No alerts recorded');
    // Try again reads again; this time it works.
    spy.mockResolvedValue([row({ id: 't1', kind: 'soc_low', severity: 'warn' })]);
    const again = tree!.root.findAll((n) => n.props?.label === 'Try again' && typeof n.props?.onPress === 'function')[0];
    await act(async () => { again.props.onPress(); });
    await settle();
    expect(byID(tree!, 'alerts-failed')).toHaveLength(0);
    expect(byID(tree!, 'alerts-t1')).toHaveLength(1);
  });

  it('E45: a new battery graded on its rating keeps its own headline and the label check, never "wearing" or "replace"', async () => {
    // The rows as E45 raises them (e45Alerts.test.ts #6, the E44 Camry), through the real evaluateAlerts.
    const { evaluateAlerts } = require('../src/domain/alerts');
    const { isReplacementInstall } = require('../src/domain/alertInputs');
    const N = require('./fixtures/e45Alerts_2026-11.json').camry_new_battery_soh_watch;
    const sohOf = (legacy: Record<string, unknown>) => ({
      soh: NaN, sohByArrhenius: null, confidence: 0, resistance: 0.0047, estimatedCca: null, basis: 'insufficient-data', band: 'unknown',
      factors: [], cranksSeen: 6, cranksUsable: 4, monthsRemaining: null, legacy,
    });
    const ctx = (soh: unknown) => ({
      vehicleName: FIX.vehicleName, telemetry: null, socState: null, recentCranks: [], lastSeenAt: null, soh,
      installedAt: N.battery.installed_at, now: N.alert.created_at, ratedCca: N.battery.rated_cca, chemistry: N.battery.chemistry,
      replacedRecently: isReplacementInstall(N.battery.installed_at, N.vehicle_batteries, N.battery.id),
    });
    const watch = evaluateAlerts(ctx(sohOf({ soh: N.legacy_soh, band: 'watch', confidence: 0.5, n: 4, basis: 'rated' })))
      .find((c: { kind: string }) => c.kind === 'soh_watch');
    const replace = evaluateAlerts(ctx(sohOf({ soh: 0.3, band: 'replace', confidence: 0.6, n: 5, basis: 'rated' })))
      .find((c: { kind: string }) => c.kind === 'soh_replace');
    expect(watch.title).toBe(`${FIX.vehicleName}: new battery reads weaker than its rating`);
    expect(replace.title).toBe(`${FIX.vehicleName}: new battery reads far weaker than its rating`);
    const { NEW_BATTERY_WHAT_TO_DO } = require('../src/ui/alertDisplay');
    const r = await mount([
      row({ id: 'nw', kind: 'soh_watch', severity: watch.severity, title: watch.title, body: watch.body }),
      row({ id: 'nr', vehicle_id: 'veh-x', kind: 'soh_replace', severity: replace.severity, title: replace.title, body: replace.body }),
    ]);
    // veh-x is not in the fleet: the dismissed view lists it under Other vehicles; open everything to read both cards.
    await act(async () => { r.root.findAll((n) => n.props?.label === 'Show alerts you\'ve dismissed' && typeof n.props?.onPress === 'function')[0].props.onPress(); });
    await settle();
    await act(async () => { vehicleToggle(r, 'alerts-other-toggle').props.onPress(); });
    for (const id of ['nw', 'nr']) {
      const closed = textsIn(byID(r, `alerts-${id}`)[0]);
      expect(closed).toContain(NEW_BATTERY_WHAT_TO_DO);
      expect(closed.join(' ')).not.toMatch(/Battery is wearing|No action needed yet|plan to replace|plan a replacement|may need replacing/i);
    }
    expect(textsIn(byID(r, 'alerts-nw')[0])).toContain('New battery reads weaker than its rating');
    expect(textsIn(byID(r, 'alerts-nr')[0])).toContain('New battery reads far weaker than its rating');
    // Severity is the domain's, unchanged: the alert is not suppressed or softened, only not misworded.
    expect(textsIn(byID(r, 'alerts-nw')[0])).toContain(SEVERITY_WORDS.warn);
    expect(textsIn(byID(r, 'alerts-nr')[0])).toContain(SEVERITY_WORDS.critical);
    // An ordinary soh_watch still reads GLANCE_TITLE (the first describe pins it); the exception is the title only.
    const { isNewBatteryRatedAlert } = require('../src/domain/alerts');
    expect(isNewBatteryRatedAlert({ kind: 'soh_watch', title: 'Car: battery is weakening' })).toBe(false);
    expect(isNewBatteryRatedAlert({ kind: 'soc_low', title: 'Car: new battery reads weaker than its rating' })).toBe(false);
  });

  it('the dismissed view: a cleared or dismissed row says so, "Was:" its severity, and Other vehicles counts only open rows', async () => {
    const r = await mount([
      row({ id: 'gone-crit', vehicle_id: 'gone', kind: 'soh_replace', severity: 'critical', title: 'Gone car: replace the battery', resolved_at: NOW - 60 }),
      row({ id: 'acked', kind: 'soc_low', severity: 'warn', title: `${FIX.vehicleName}: charge is low`, acknowledged_at: NOW - 30 }),
      row({ id: 'live', kind: 'rin_jump', severity: 'warn', title: `${FIX.vehicleName}: resistance jumped` }),
    ]);
    await act(async () => { r.root.findAll((n) => n.props?.label === 'Show alerts you\'ve dismissed' && typeof n.props?.onPress === 'function')[0].props.onPress(); });
    await settle();
    // The only row outside the fleet is cleared: the closed group names no present news.
    expect(texts(r)).toContain('Other vehicles (1)');
    expect(byID(r, 'alerts-other-summary')).toHaveLength(0);
    expect(texts(r)).not.toContain('1 needs attention');
    await act(async () => { vehicleToggle(r, 'alerts-other-toggle').props.onPress(); });
    const cleared = textsIn(byID(r, 'alerts-gone-crit')[0]);
    expect(cleared).toContain('Cleared');
    expect(cleared).not.toContain(SEVERITY_WORDS.critical);
    expect(textsIn(byID(r, 'alerts-gone-crit-when')[0]).join('')).toMatch(new RegExp(` · Was: ${SEVERITY_WORDS.critical}$`));
    const dismissed = textsIn(byID(r, 'alerts-acked')[0]);
    expect(dismissed).toContain('Dismissed');
    expect(dismissed).not.toContain(SEVERITY_WORDS.warn);
    expect(textsIn(byID(r, 'alerts-acked-when')[0]).join('')).toMatch(new RegExp(` · Was: ${SEVERITY_WORDS.warn}$`));
    // An open row in the same view keeps its present-tense word.
    expect(textsIn(byID(r, 'alerts-live')[0])).toContain(SEVERITY_WORDS.warn);
    expect(textsIn(byID(r, 'alerts-live-when')[0]).join('')).not.toMatch(/Was:/);
  });

  it('Details ends the date line (spec A.8.7 wireframe): one row with the date, its body below, closed', async () => {
    const r = await mount([row({ id: 'd1', kind: 'soc_low', severity: 'warn', title: `${FIX.vehicleName}: charge is low`, body: 'Body d1.' })]);
    const when = byID(r, 'alerts-d1-when')[0];
    const toggle = vehicleToggle(r, 'alerts-d1-body-toggle');
    expect(toggle.props.accessibilityRole).toBe('button');
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    expect(StyleSheet.flatten(toggle.props.style({ pressed: false })).minHeight).toBeGreaterThanOrEqual(44);
    // The date and the toggle share the nearest row.
    let rowNode: TestRenderer.ReactTestInstance | null = when.parent;
    while (rowNode && !(typeof rowNode.type === 'string' && StyleSheet.flatten(rowNode.props.style)?.flexDirection === 'row')) rowNode = rowNode.parent;
    expect(rowNode).not.toBeNull();
    expect(rowNode!.findAll((n) => n.props?.testID === 'alerts-d1-body-toggle').length).toBeGreaterThan(0);
    expect(textsIn(byID(r, 'alerts-d1')[0])).not.toContain('Body d1.');
    await act(async () => { toggle.props.onPress(); });
    expect(vehicleToggle(r, 'alerts-d1-body-toggle').props.accessibilityState).toEqual({ expanded: true });
    const inCard = textsIn(byID(r, 'alerts-d1')[0]);
    expect(inCard.slice(inCard.indexOf('Details') + 1, inCard.indexOf('Details') + 3)).toEqual([`${FIX.vehicleName}: charge is low`, 'Body d1.']);
  });
});
