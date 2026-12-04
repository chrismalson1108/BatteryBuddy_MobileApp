/**
 * E46 P1b (spec A.2.1, A.8.1, A.8.7, C.3, D.1): My vehicles and the tab bar at the five QA widths.
 *
 * My vehicles: it renders at 390, 744, 834, 1032 and 1376; every testID it has at 390 is still there at every other
 * width (layout never drops content), with no exceptions, the wide card included; its FlatList takes numColumns = min(L.fleetColumns, fleet.length) with NO columnWrapperStyle at one
 * column (FlatList throws on it, in production too); the wide cards (`fleet-wide`) are used at expanded for 2 vehicles
 * or fewer, with gauges at L.gauge.size; the grid cells are L.columnWidth('dashboard', n) wide; the content column is
 * capped at 1120 + 2 x pad; and a "How sure is this?" opened at 390 is still open after the window crosses 600 and
 * 900 (which changes numColumns, so the FlatList's key, so it remounts). The wide card's footer is in its left column
 * (A.8.1), and opening "How sure is this?" never runs LayoutAnimation inside the fleet FlatList (A.4.5).
 *
 * The tab bar: "Drives" (route /trips unchanged), labels beside the icons from 600, label size and the grouped
 * paddingHorizontal from L at every width, active tint goodText, the badge = warn + critical rows of vehicles in the
 * fleet (never info, never an archived vehicle's), coloured onWatch on watch, or onDanger on dangerFill when any is
 * critical; and the "+" in the My vehicles header opens Add a monitor.
 *
 * ⚠️ A RENDER IN JEST IS NOT THE SCREEN ON AN iPAD: no layout engine here, so overflow and clipping are spec D.2's.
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
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  // The tab layout's <Tabs>: records the props it was given, as the navigator would read them.
  const tabs: { props: any; screens: Record<string, any> } = { props: null, screens: {} };
  const Tabs = Object.assign((p: any) => { tabs.props = p; return R.createElement(R.Fragment, null, p.children); }, {
    Screen: (p: any) => { tabs.screens[p.name] = p.options; return null; },
  });
  return {
    __params: params,
    __router: router,
    __tabs: tabs,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
    Tabs,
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
// Spec A.4.5: animateLayout() returns early under Jest, so only a spy can see a call (the real one still runs).
jest.mock('../src/ui/motion', () => {
  const actual = jest.requireActual('../src/ui/motion');
  return { ...actual, animateLayout: jest.fn(actual.animateLayout) };
});

import * as SE from '../src/domain/sohEstimation';
import { CONTENT_MAX, layoutFor } from '../src/ui/layout';
import { lightTheme } from '../src/ui/theme';
import { resetPushGuard } from '../src/ui/nav';
import { FIX, fixtureStore, resetFixture } from '../test-utils/storeFixture';
import { QA_WIDTHS, setWindow } from '../test-utils/window';
import type { VehicleSummary } from '../src/state/store';

/** The window height each QA width is drawn at (portrait iPads; 1376 is the 13" in landscape). */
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
async function mountOnly(el: React.ReactElement): Promise<ReactTestRenderer> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  mounted.add(tree!);
  await settle();
  return tree!;
}
async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  const tree = await mountOnly(el);
  expect(tree.toJSON()).not.toBeNull();
  return tree;
}
/** A store change with nothing mounted, so no tree from the last render re-renders outside act. */
async function setStore(state: Record<string, unknown>): Promise<void> {
  await unmountAll();
  fixtureStore.setState(state);
}
/** Unmount whatever is on screen FIRST, then change the window (so no stale tree re-renders outside act), then render. */
async function renderAt(w: number, el: React.ReactElement): Promise<ReactTestRenderer> {
  await unmountAll();
  setWindow(w, HEIGHT[w]);
  return render(el);
}

function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
const flatText = (tree: ReactTestRenderer) => textOf(tree.toJSON()).replace(/\s+/g, ' ');
const flat = (s: unknown) => (StyleSheet.flatten(s as any) ?? {}) as Record<string, any>;
const byID = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string');
const testIDs = (tree: ReactTestRenderer) => new Set(tree.root.findAll((n) => typeof n.props?.testID === 'string')
  .map((n) => n.props.testID as string));
/** The fleet's FlatList (the composite carrying numColumns). */
const list = (tree: ReactTestRenderer) => {
  const hits = tree.root.findAll((n) => typeof n.type !== 'string' && n.props?.numColumns != null && n.props?.renderItem != null);
  expect(hits.length).toBe(1);
  return hits[0];
};

const Fleet = () => require('../src/app/(tabs)/index').default;
const Tabs = () => require('../src/app/(tabs)/_layout').default;

/** computeSoh over ten rested starts at linear health 0.97 (e46QaFixesD's goodSoh), as Good / Estimated. */
function goodSoh(newestS: number): SE.SohResult {
  const r25 = SE.expectedNewResistance(FIX.ratedCca, 0) * (2 - 0.97);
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
  const computed = SE.computeSoh({ cranks, ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: newestS + 60 });
  return { ...computed, q: { ...computed.q!, tier: 'estimated' as const, value: 95, lo: 90, hi: 99 } };
}

/**
 * The fixture vehicle, plus copies with their own ids and names, all with a usable charge (a rest 15 h ago) and a Good
 * health figure. ⚠️ THE HEALTH IS THERE SO THE CARD DRAWS A STATUS LINE: the fixture's own (no figure) is R12, which
 * My Vehicles no longer draws (E50), and these tests pin where the status line sits on the grid and the wide card.
 * `quiet: true` keeps the fixture's own health, for the card with no status line.
 */
function fleetOf(k: number, o: { quiet?: boolean } = {}): VehicleSummary[] {
  const base = fixtureStore.getState().fleet[0] as VehicleSummary;
  const nowS = NOW();
  const one = (i: number): VehicleSummary => ({
    ...base,
    ...(o.quiet ? {} : { soh: goodSoh(nowS - 86400), sohProvisional: null }),
    vehicle: { ...base.vehicle, id: i === 0 ? FIX.vehicleId : `veh-p1b-${i}`, name: i === 0 ? FIX.vehicleName : `Car ${i + 1}` },
    tempValid: true,
    lastSample: { epoch_s: nowS - 60, volts: 14.1, amps: 8, temp_c: 30, soc: null } as any,
    lastRest: { epochS: nowS - 15 * 3600, volts: 12.78, tempC: 21, tempValid: true, restedS: 12 * 3600, drivenSince: true, excluded: null } as any,
    chargeInputs: { stop: null, board: null, cal: null } as any,
  });
  return Array.from({ length: k }, (_, i) => one(i));
}

function alert(over: Record<string, unknown>) {
  return {
    id: `al-${Math.random().toString(36).slice(2)}`, vehicle_id: FIX.vehicleId, device_id: null, kind: 'rin_jump', severity: 'warn',
    title: `${FIX.vehicleName}: resistance jumped`, body: 'body', created_at: NOW() - 600, acknowledged_at: null,
    snoozed_until: null, notified_at: null, resolved_at: null, ...over,
  };
}

/** IDs that exist only on the wide card (spec D.1 item 2). Every grid ID is on it as well (D.1 item 1). */
const WIDE_ONLY = /^(fleet-wide|fleet-card-wide-row|fleet-card-open-figures|fleet-card-(charge|health)(-gauge|-words))$/;

beforeEach(() => { resetFixture(); resetPushGuard(); require('expo-router').__router.push.mockClear(); });
afterEach(async () => { await unmountAll(); setWindow(390, 844); });

/* ------------------------------------------------------------------ My vehicles */

describe('My vehicles at the five QA widths', () => {
  for (const k of [1, 2, 3]) {
    it(`${k} vehicle${k === 1 ? '' : 's'}: renders, keeps every 390 testID, numColumns by the rule, wide cards only at expanded <= 2`, async () => {
      await setStore({ fleet: fleetOf(k) });
      const at390 = testIDs(await renderAt(390, React.createElement(Fleet())));
      for (const w of QA_WIDTHS) {
        const L = layoutFor(w, HEIGHT[w]);
        // eslint-disable-next-line no-await-in-loop
        const tree = await renderAt(w, React.createElement(Fleet()));
        const ids = testIDs(tree);
        const wide = L.sizeClass === 'expanded' && k <= 2;
        // 1. Layout never drops content.
        for (const id of at390) expect([w, id, ids.has(id)]).toEqual([w, id, true]);
        // 2. The column rule, and never a columnWrapperStyle at one column.
        const fl = list(tree);
        const n = wide ? 1 : Math.min(L.fleetColumns, k);
        expect([w, fl.props.numColumns]).toEqual([w, n]);
        if (n === 1) expect(fl.props.columnWrapperStyle).toBeUndefined();
        else expect(flat(fl.props.columnWrapperStyle)).toMatchObject({ gap: L.gap, alignItems: 'stretch' });
        expect(ids.has('fleet-wide')).toBe(wide);
        expect(byID(tree, 'fleet-card')).toHaveLength(k);
        expect(byID(tree, 'fleet-card-wide-row')).toHaveLength(wide ? k : 0);
        for (const id of ids) if (WIDE_ONLY.test(id)) expect([w, id, wide]).toEqual([w, id, true]);
        // 3. Sizes from L: each grid cell is the column width; each wide gauge is L.gauge.size.
        if (n > 1) {
          const cells = tree.root.findAll((x) => typeof x.type === 'string' && flat(x.props.style).width === L.columnWidth('dashboard', n));
          expect(cells.length).toBeGreaterThanOrEqual(k);
        }
        if (wide) {
          for (const g of ['fleet-card-charge-gauge', 'fleet-card-health-gauge']) {
            const gauges = tree.root.findAll((x) => x.props?.testID === g && x.props?.size != null && typeof x.type !== 'string');
            expect(gauges).toHaveLength(k);
            for (const gg of gauges) expect([w, g, gg.props.size]).toEqual([w, g, L.gauge.size]);
          }
          // A.8.1: the footer ("Updated", "How sure is this?") is in the LEFT column with the name and status, and the
          // gauges' half has the chevron at the trailing edge; both halves open the vehicle, VoiceOver reads one.
          for (const row of byID(tree, 'fleet-card-wide-row')) {
            const [left, right] = row.children as any[];
            for (const id of ['fleet-card-open', 'fleet-card-status', 'fleet-card-updated', 'fleet-card-details-toggle']) {
              expect([w, id, left.findAll((x: any) => x.props?.testID === id).length > 0]).toEqual([w, id, true]);
              expect([w, id, right.findAll((x: any) => x.props?.testID === id).length]).toEqual([w, id, 0]);
            }
            const figs = row.findAll((x: any) => x.props?.testID === 'fleet-card-open-figures' && typeof x.props?.onPress === 'function')[0];
            expect(figs.props.accessibilityElementsHidden).toBe(true);
            expect(figs.props.importantForAccessibility).toBe('no-hide-descendants');
            expect(figs.findAll((x: any) => x.props?.testID === 'fleet-card-charge-gauge').length).toBeGreaterThan(0);
          }
        }
        // 5. The dashboard column: content capped at 1120 + 2 x pad, padded by L.pad.
        expect(flat(fl.props.contentContainerStyle)).toMatchObject({ maxWidth: CONTENT_MAX.dashboard + 2 * L.pad, paddingHorizontal: L.pad });
      }
    });
  }

  it('at 390 the FlatList is one column with no columnWrapperStyle (FlatList.js throws on one), whatever the fleet size', async () => {
    for (const k of [1, 2, 3]) {
      await setStore({ fleet: fleetOf(k) });
      const fl = list(await render(React.createElement(Fleet())));
      expect(fl.props.numColumns).toBe(1);
      expect(fl.props.columnWrapperStyle).toBeUndefined();
    }
  });

  it('744: 2 columns; 1032 and 1376 with 2 vehicles: fleet-wide; 1376 with 3: 3 columns; 1032 with 3: 2 columns', async () => {
    const at = async (w: number, k: number) => {
      await setStore({ fleet: fleetOf(k) });
      const tree = await renderAt(w, React.createElement(Fleet()));
      return { n: list(tree).props.numColumns, wide: testIDs(tree).has('fleet-wide') };
    };
    expect(await at(744, 2)).toEqual({ n: 2, wide: false });
    expect(await at(744, 3)).toEqual({ n: 2, wide: false });
    expect(await at(1032, 2)).toEqual({ n: 1, wide: true });
    expect(await at(1376, 2)).toEqual({ n: 1, wide: true });
    expect(await at(1376, 3)).toEqual({ n: 3, wide: false });
    expect(await at(1032, 3)).toEqual({ n: 2, wide: false });
    expect(await at(1376, 1)).toEqual({ n: 1, wide: true });
  });

  it('"How sure is this?" opened at 390 stays open across 600 and 900 (the list remounts with a new key)', async () => {
    await setStore({ fleet: fleetOf(2) });
    const tree = await render(React.createElement(Fleet()));
    // The Pressables themselves (vehicleDisclosures' shape), one per card.
    const toggles = () => tree.root.findAll((n) => n.props?.testID === 'fleet-card-details-toggle' && typeof n.type !== 'string'
      && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null);
    expect(byID(tree, 'fleet-card-details')).toHaveLength(0);
    await act(async () => { toggles()[0].props.onPress(); });
    expect(byID(tree, 'fleet-card-details')).toHaveLength(1);
    for (const w of [744, 1032, 390]) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { setWindow(w, HEIGHT[w]); });
      // eslint-disable-next-line no-await-in-loop
      await settle();
      expect([w, byID(tree, 'fleet-card-details').length]).toEqual([w, 1]);
      expect(toggles()).toHaveLength(2);
      expect(toggles()[0].props.accessibilityState.expanded).toBe(true);
      expect(toggles()[1].props.accessibilityState.expanded).toBe(false);
    }
  });

  it('"How sure is this?" never runs LayoutAnimation inside the fleet FlatList (A.4.5), at every width', async () => {
    const { animateLayout } = require('../src/ui/motion') as { animateLayout: jest.Mock };
    await setStore({ fleet: fleetOf(2) });
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      const tree = await renderAt(w, React.createElement(Fleet()));
      animateLayout.mockClear();
      const toggle = tree.root.findAll((n) => n.props?.testID === 'fleet-card-details-toggle' && typeof n.type !== 'string'
        && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null)[0];
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { toggle.props.onPress(); });
      expect([w, byID(tree, 'fleet-card-details').length]).toEqual([w, 1]);
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { toggle.props.onPress(); });
      expect([w, byID(tree, 'fleet-card-details').length]).toEqual([w, 0]);
      expect([w, animateLayout.mock.calls.length]).toEqual([w, 0]);
    }
  });

  it('a stretched grid card: the open-the-vehicle Pressable grows into the extra height (no dead zone)', async () => {
    await setStore({ fleet: fleetOf(2) });
    const tree = await renderAt(834, React.createElement(Fleet()));
    const opens = tree.root.findAll((n) => n.props?.testID === 'fleet-card-open' && typeof n.type === 'string');
    expect(opens).toHaveLength(2);
    for (const o of opens) expect(flat(o.props.style).flexGrow).toBe(1);
  });

  it('the figures and the status line are the same on the grid and the wide card', async () => {
    await setStore({ fleet: fleetOf(1) });
    const gridTree = await render(React.createElement(Fleet()));
    const grid = flatText(gridTree);
    const gridStatus = textOf(byID(gridTree, 'fleet-card-status')[0]).replace(/\s+/g, ' ').trim();
    const tree = await renderAt(1032, React.createElement(Fleet()));
    const wideText = flatText(tree);
    const num = (s: string, title: string) => new RegExp(`${title} (\\d+%|—)`).exec(s)?.[1];
    for (const title of ['State of charge', 'State of health']) {
      expect(num(grid, title)).toBeDefined();
      expect(num(wideText, title)).toBe(num(grid, title));
    }
    // The status line, by its ID (the wide card reads name, status, footer, then the gauges: A.8.1's left column first).
    expect(gridStatus).toMatch(/\w/);
    expect(textOf(byID(tree, 'fleet-card-status')[0]).replace(/\s+/g, ' ').trim()).toBe(gridStatus);
    expect(grid).toContain(`Test Falcon 2009 Ford Falcon ${gridStatus}`);
    expect(wideText).toContain(`Test Falcon 2009 Ford Falcon ${gridStatus}`);
    // The same footer, toggle and status as the grid card (the edge bar and pill are pinned in e46FleetHonesty).
    for (const id of ['fleet-card-updated', 'fleet-card-details-toggle', 'fleet-card-open', 'fleet-card-status']) {
      expect([id, tree.root.findAll((n) => n.props?.testID === id).length > 0]).toEqual([id, true]);
    }
  });

  it('E50: a card whose status is not drawn (R12, "Still learning") has no status line on the grid or the wide card; the wide card\'s left column is the name and the footer', async () => {
    await setStore({ fleet: fleetOf(1, { quiet: true }) });
    const gridTree = await render(React.createElement(Fleet()));
    expect(byID(gridTree, 'fleet-card-status')).toHaveLength(0);
    expect(flatText(gridTree)).not.toContain('Still learning');
    expect(byID(gridTree, 'fleet-card-updated')).toHaveLength(1);
    const tree = await renderAt(1032, React.createElement(Fleet()));
    expect(byID(tree, 'fleet-card-status')).toHaveLength(0);
    expect(flatText(tree)).not.toContain('Still learning');
    const [left] = byID(tree, 'fleet-card-wide-row')[0].children as any[];
    for (const id of ['fleet-card-open', 'fleet-card-updated', 'fleet-card-details-toggle']) {
      expect([id, left.findAll((x: any) => x.props?.testID === id).length > 0]).toEqual([id, true]);
    }
  });

  it('loading (not ready, nothing cached): two skeleton cards and "Loading your vehicles…", never the empty state', async () => {
    for (const w of QA_WIDTHS) {
      await setStore({ ready: false, fleet: [] });
      // eslint-disable-next-line no-await-in-loop
      const tree = await renderAt(w, React.createElement(Fleet()));
      expect(byID(tree, 'fleet-skeleton')).toHaveLength(1);
      expect(flatText(tree)).toContain('Loading your vehicles…');
      expect(flatText(tree)).not.toContain('No vehicles yet');
    }
  });

  it('empty: the Mark, "No vehicles yet", the plain body, [Add a monitor] (opens /connect), "Built by"', async () => {
    await setStore({ fleet: [] });
    const tree = await render(React.createElement(Fleet()));
    const text = flatText(tree);
    expect(text).toContain('No vehicles yet');
    expect(text).toContain("BatteryBuddy watches your car battery's charge and health. Add a monitor to get started.");
    expect(text).toContain('Built by');
    const add = tree.root.findAll((n) => n.props?.testID === 'fleet-empty-add' && typeof n.props?.onPress === 'function')[0];
    await act(async () => { add.props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith('/connect');
  });

  it('the footer "Add a monitor" is a secondary button capped at 360 and opens /connect', async () => {
    const tree = await render(React.createElement(Fleet()));
    const add = tree.root.findAll((n) => n.props?.testID === 'fleet-add-monitor' && typeof n.props?.onPress === 'function'
      && n.props?.variant === 'secondary')[0];
    expect(add.props.fullWidth).toBe(false);
    await act(async () => { add.props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith('/connect');
  });
});

/* ------------------------------------------------------------------ the banner */

describe('the attention banner (A.8.1, A.9 row 28)', () => {
  const banner = async (alerts: any[], k = 1, w = 390) => {
    await setStore({ fleet: fleetOf(k), alerts });
    const tree = await renderAt(w, React.createElement(Fleet()));
    const b = byID(tree, 'home-alert-banner');
    return { tree, shown: b.length > 0, text: b.length ? textOf(byID(tree, 'home-alert-banner-text')[0]) : null };
  };

  it('hidden with only info alerts open (it read "0 things to watch"), at every width', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      const r = await banner([alert({ severity: 'info', kind: 'agm_undercharge' })], 1, w);
      expect([w, r.shown]).toEqual([w, false]);
      expect(flatText(r.tree)).not.toMatch(/to watch|to check soon|attention now/);
    }
  });

  it('hidden for an alert on a vehicle not in the fleet, or acknowledged, or snoozed', async () => {
    expect((await banner([alert({ vehicle_id: 'veh-archived' })])).shown).toBe(false);
    expect((await banner([alert({ acknowledged_at: NOW() - 60 })])).shown).toBe(false);
    expect((await banner([alert({ snoozed_until: NOW() + 3600 })])).shown).toBe(false);
  });

  it('warn: "{n} vehicle(s) to check soon" with the triangle, on watchTint, "Review ›" opens Alerts', async () => {
    const one = await banner([alert({}), alert({ kind: 'crank_weak' })]);
    expect(one.text).toBe('1 vehicle to check soon');
    const glyph = one.tree.root.findAll((n) => n.props?.testID === 'home-alert-banner-glyph' && n.props?.name != null)[0];
    expect(glyph.props.name).toBe('triangle');
    expect(flatText(one.tree)).toContain('Review');
    const b = one.tree.root.findAll((n) => n.props?.testID === 'home-alert-banner' && typeof n.props?.onPress === 'function')[0];
    expect(b.props.accessibilityRole).toBe('button');
    const strip = b.findAll((n) => typeof n.type === 'string' && flat(n.props.style).backgroundColor === lightTheme.watchTint);
    expect(strip.length).toBeGreaterThan(0);
    await act(async () => { b.props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith('/alerts');
    const two = await banner([alert({}), alert({ vehicle_id: 'veh-p1b-1' })], 2);
    expect(two.text).toBe('2 vehicles to check soon');
  });

  it('critical: "{n} vehicle(s) need(s) attention now" with the octagon, on badTint', async () => {
    const r = await banner([alert({}), alert({ kind: 'no_start', severity: 'critical', vehicle_id: 'veh-p1b-1' })], 2);
    expect(r.text).toBe('1 vehicle needs attention now');
    const glyph = r.tree.root.findAll((n) => n.props?.testID === 'home-alert-banner-glyph' && n.props?.name != null)[0];
    expect(glyph.props.name).toBe('octagon');
    const b = byID(r.tree, 'home-alert-banner')[0];
    expect(b.findAll((n) => typeof n.type === 'string' && flat(n.props.style).backgroundColor === lightTheme.badTint).length).toBeGreaterThan(0);
    const both = await banner([alert({ severity: 'critical', kind: 'no_start' }), alert({ severity: 'critical', kind: 'no_start', vehicle_id: 'veh-p1b-1' })], 2);
    expect(both.text).toBe('2 vehicles need attention now');
  });
});

/* ------------------------------------------------------------------ the tab bar */

describe('the tab bar ((tabs)/_layout.tsx)', () => {
  const tabsAt = async (w: number) => {
    await unmountAll();
    setWindow(w, HEIGHT[w]);
    await mountOnly(React.createElement(Tabs()));
    return require('expo-router').__tabs as { props: any; screens: Record<string, any> };
  };

  it('"Drives" (route /trips unchanged); labels beside the icons from 600; size and grouping from L; goodText active', async () => {
    for (const w of QA_WIDTHS) {
      const L = layoutFor(w, HEIGHT[w]);
      // eslint-disable-next-line no-await-in-loop
      const tabs = await tabsAt(w);
      const o = tabs.props.screenOptions;
      expect([w, flat(o.tabBarStyle).paddingHorizontal]).toEqual([w, L.tabBar.sidePad]);
      expect([w, o.tabBarLabelPosition]).toEqual([w, w >= 600 ? 'beside-icon' : 'below-icon']);
      expect([w, flat(o.tabBarLabelStyle).fontSize]).toEqual([w, w >= 600 ? 13 : 11]);
      expect(o.tabBarActiveTintColor).toBe(lightTheme.goodText);
      expect(o.tabBarInactiveTintColor).toBe(lightTheme.textDim);
      expect(tabs.screens.trips).toMatchObject({ title: 'Drives', tabBarLabel: 'Drives' });
      expect(JSON.stringify(tabs.screens)).not.toContain('Trips');
      expect(tabs.screens.index).toMatchObject({ title: 'My vehicles', tabBarLabel: 'Vehicles' });
      // iOS navigation titles do not scale with Dynamic Type (it clipped to "My vehicl" at AX3XL).
      expect(o.headerTitleAllowFontScaling).toBe(false);
    }
    // The grouping the spec computes: 0 compact, then 72 / 117 / 216 / 388.
    expect(QA_WIDTHS.map((w) => layoutFor(w, HEIGHT[w]).tabBar.sidePad)).toEqual([0, 72, 117, 216, 388]);
  });

  it('the badge: warn + critical rows of vehicles in the fleet only, never info; onWatch on watch, onDanger on dangerFill', async () => {
    const badge = async (alerts: any[]) => {
      await setStore({ fleet: fleetOf(2), alerts });
      const tabs = await tabsAt(390);
      return { n: tabs.screens.alerts.tabBarBadge, style: flat(tabs.screens.alerts.tabBarBadgeStyle) };
    };
    expect((await badge([])).n).toBeUndefined();
    expect((await badge([alert({ severity: 'info', kind: 'agm_undercharge' })])).n).toBeUndefined();
    // An archived (not in the fleet) vehicle's critical never badges.
    expect((await badge([alert({ severity: 'critical', vehicle_id: 'veh-archived', kind: 'no_start' })])).n).toBeUndefined();
    const warn = await badge([
      alert({}), alert({ severity: 'info', kind: 'agm_undercharge' }), alert({ severity: 'critical', vehicle_id: 'veh-archived', kind: 'no_start' }),
    ]);
    expect(warn.n).toBe(1);
    expect(warn.style).toMatchObject({ backgroundColor: lightTheme.watch, color: lightTheme.onWatch });
    const crit = await badge([alert({}), alert({ severity: 'critical', kind: 'no_start', vehicle_id: 'veh-p1b-1' })]);
    expect(crit.n).toBe(2);
    expect(crit.style).toMatchObject({ backgroundColor: lightTheme.dangerFill, color: lightTheme.onDanger });
    expect(JSON.stringify(crit.style)).not.toContain('#fff"');
  });

  it('the "+" in the My vehicles header opens Add a monitor', async () => {
    const tabs = await tabsAt(390);
    const right = tabs.screens.index.headerRight;
    expect(typeof right).toBe('function');
    const tree = await render(React.createElement(() => right({})));
    const plus = tree.root.findAll((n) => n.props?.testID === 'fleet-add-monitor-header' && typeof n.props?.onPress === 'function')[0];
    expect(plus.props.accessibilityLabel).toBe('Add a monitor');
    expect(plus.props.accessibilityRole).toBe('button');
    await act(async () => { plus.props.onPress(); });
    expect(require('expo-router').__router.push).toHaveBeenCalledWith('/connect');
  });
});

/* ------------------------------------------------------------------ C4, where the card now lives */

/**
 * oneConstantPerQuantity's C4 check reads only vehicle/[id].tsx and (tabs)/index.tsx, and P1b moved the card into
 * src/ui/fleet (it is frozen, so P1b cannot widen it). The same patterns over src/ui/fleet, comments stripped the
 * same way, and the scan must find VehicleCard.tsx so a wrong path cannot make it pass vacuously.
 */
describe('src/ui/fleet keeps C4 (one constant per quantity)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const path = require('path') as typeof import('path');
  const fs = require('fs') as typeof import('fs');
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const NAMES = [
    'MONTHS_REMAINING_MIN_CRANKS', 'MONTHS_REMAINING_MIN_SPAN_DAYS', 'monthsRemaining', 'projectMonthsRemaining',
    'restedVoltsBefore', 'assessParasitic', 'liveDrainConcern', 'quiescentDrawAmps',
  ];
  it('no deprecated name, no SETTLED_REST_S, no invented 600 CCA', () => {
    const dir = path.join(__dirname, '..', 'src', 'ui', 'fleet');
    const files = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f));
    expect(files).toContain('VehicleCard.tsx');
    for (const f of files) {
      const code = strip(fs.readFileSync(path.join(dir, f), 'utf8'));
      for (const n of NAMES) expect([f, n, new RegExp(`\\b${n}\\b`).test(code)]).toEqual([f, n, false]);
      expect([f, /\bSETTLED_REST_S\b/.test(code)]).toEqual([f, false]);
      expect([f, /rated_cca\s*\?\?\s*600/.test(code)]).toEqual([f, false]);
    }
  });
});

/* ------------------------------------------------------------------ compiled on a device */

/**
 * The fleet's new components are compiled by the React Compiler on a device (spec B.3a, C.0): a CompileError would skip
 * a component silently, and a clock read in one would be cached on its props. The same logger method as
 * e46CompilerRatchet (F0's file, which P1b does not edit).
 */
describe('src/ui/fleet and the tab layout under the React Compiler', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const path = require('path') as typeof import('path');
  const fs = require('fs') as typeof import('fs');
  type Ev = { kind: string; fnName?: string | null; detail?: unknown };
  const compile = (file: string) => {
    const babel = require('@babel/core') as typeof import('@babel/core');
    const events: Ev[] = [];
    babel.transformFileSync(file, {
      babelrc: false, configFile: false, filename: file,
      presets: [[require.resolve('@babel/preset-typescript'), { isTSX: true, allExtensions: true }]],
      plugins: [
        [require.resolve('babel-plugin-react-compiler'), { target: '19', panicThreshold: 'none', logger: { logEvent(_f: string, ev: Ev) { events.push(ev); } } }],
        require.resolve('@babel/plugin-syntax-jsx'),
      ],
    });
    return events;
  };
  const ROOT = path.join(__dirname, '..');
  const FILES: [string, string[]][] = [
    ['src/ui/fleet/VehicleCard.tsx', ['VehicleCard', 'FleetFigure', 'WideFigure', 'CardDetails', 'FleetSkeletons']],
    ['src/ui/fleet/AttentionBanner.tsx', ['AttentionBanner']],
    ['src/ui/fleet/FleetAddButton.tsx', ['FleetAddButton']],
    ['src/app/(tabs)/_layout.tsx', ['TabsLayout']],
  ];
  it.each(FILES)('%s: no CompileError, %j compiled, no clock read', (rel, names) => {
    const events = compile(path.join(ROOT, rel));
    expect(events.filter((e) => e.kind === 'CompileError' || e.kind === 'PipelineError').map((e) => `${e.fnName}: ${JSON.stringify(e.detail).slice(0, 200)}`)).toEqual([]);
    expect(events.filter((e) => e.kind === 'CompileSuccess').map((e) => e.fnName)).toEqual(expect.arrayContaining(names));
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/Date\.now\(|new Date\(\s*\)/);
  }, 60_000);
});
