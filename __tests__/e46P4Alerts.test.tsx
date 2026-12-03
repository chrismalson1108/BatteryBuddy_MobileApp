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
      row({ id: 'crit', kind: 'parasitic_drain', severity: 'critical', title: 'Drain: critical', created_at: NOW - 2 * DAY }),
      row({ id: 'warn', kind: 'parasitic_drain', severity: 'warn', title: 'Drain: warn', created_at: NOW - DAY }),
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
    expect(opened).toContain('Drain: critical');
    expect(opened).not.toContain('Drain: warn');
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
    expect(kinds.length).toBeGreaterThanOrEqual(18);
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
