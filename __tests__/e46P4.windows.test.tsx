/**
 * E46 P4 (spec A.3.1, A.8.7-A.8.9, A.8.12 Export, C.6 "Reading width"; D.1): the P4 screens at the five QA widths.
 *
 * For Alerts, Settings, Account and Export: the scroll content is the reading column, maxWidth 680 + 2 x pad, centred,
 * at every width; at 1032 every prose block (a sentence of 60 characters or more) is capped at MEASURE (560) by itself
 * or a parent; every testID the screen has at 390 is still there at the other widths (layout never drops content).
 * Login: its column is never wider than 440, and carries the value line. Each screen is read with every disclosure
 * opened, so a capped body behind Details is checked too.
 *
 * ⚠️ A RENDER IN JEST IS NOT THE SCREEN ON AN iPAD: no layout engine runs here, so this pins the styles that decide the
 * widths, not the pixels (spec D.2's captures are the pixels).
 */
import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';

jest.setTimeout(120_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({ supabase: () => null, isCloudConfigured: () => true, signOutCloud: async () => {} }));
jest.mock('../src/lib/sync', () => ({ syncToCloud: jest.fn(), isTransportFailure: () => false }));
const account: { current: any } = { current: { kind: 'linked', userId: 'u', email: 'a@b.c' } };
jest.mock('../src/lib/account', () => ({
  accountState: async () => account.current,
  cloudInventory: async () => ({ vehicles: 2, batteries: 3, cranks: 40, waveforms: 12, ocv: 30, samples: 9000 }),
  signOutIsDestructive: async () => false,
  signInWithPassword: jest.fn(), signUpWithPassword: jest.fn(), startLink: jest.fn(), confirmLink: jest.fn(),
  startSignIn: jest.fn(), confirmSignIn: jest.fn(), signOut: jest.fn(), refreshAndCheckLink: jest.fn(), setPassword: jest.fn(),
}));
jest.mock('../src/lib/export', () => ({ exportCsv: jest.fn(async () => null), exportArchive: jest.fn() }));
jest.mock('../src/lib/permissions', () => ({
  ...jest.requireActual('../src/lib/permissions'),
  readAllPermissions: jest.fn(async () => ({ bluetooth: 'undetermined', location: 'while-using', notifications: 'denied', camera: 'granted', precise: false })),
}));
jest.mock('expo-updates', () => ({ isEmbeddedLaunch: true, updateId: null, createdAt: null, useUpdates: () => ({ isUpdatePending: false }) }));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('expo-router', () => {
  const R = require('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    useRouter: () => router,
    useLocalSearchParams: () => ({}),
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
// The account screen's sign-out imports (not exercised here): background location and the link keeper.
jest.mock('../src/lib/tripTracker', () => ({ forgetRoutes: jest.fn(async () => {}) }));
jest.mock('../src/state/linkKeeper', () => ({ forgetLinkTarget: jest.fn(async () => {}) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import { CONTENT_MAX, layoutFor, MEASURE } from '../src/ui/layout';
import { LOGIN_CARD_MAX, LOGIN_VALUE_LINE } from '../src/ui/LoginScreen';
import { FIX, resetFixture } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';
import { QA_WIDTHS, setWindow } from '../test-utils/window';

const HEIGHT: Record<number, number> = { 390: 844, 744: 1133, 834: 1194, 1032: 1376, 1376: 1032 };
const NOW = Math.floor(Date.now() / 1000);

async function settle() {
  for (let i = 0; i < 6; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
const flat = (s: unknown) => (StyleSheet.flatten(s as any) ?? {}) as Record<string, any>;
function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.props?.children ?? null);
}

let tree: ReactTestRenderer | null = null;
async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); }
  await act(async () => { tree = TestRenderer.create(el); });
  await settle();
  await openVehicleDisclosures(tree!);
  await settle();
  return tree!;
}
const testIDs = (r: ReactTestRenderer) => new Set(r.root.findAll((n) => typeof n.props?.testID === 'string' && typeof n.type === 'string')
  .map((n) => n.props.testID as string));
const scrollStyle = (r: ReactTestRenderer, id: string) => {
  const s = r.root.findAll((n) => n.props?.testID === id && n.props?.contentContainerStyle != null)[0];
  if (!s) throw new Error(`no ${id}`);
  return flat(s.props.contentContainerStyle);
};

/** Every host Text with a sentence (>= 60 characters), and whether it or an ancestor caps it at MEASURE or less. */
function proseBlocks(r: ReactTestRenderer, minLength = 60): { text: string; capped: boolean }[] {
  const texts = r.root.findAll((n) => (n.type as unknown) === 'Text' && !(n.parent && (n.parent.type as unknown) === 'Text'));
  return texts.map((n) => {
    const text = textOf(n);
    let capped = false;
    for (let p: ReactTestInstance | null = n; p; p = p.parent) {
      if (typeof p.type === 'string') {
        const mw = flat(p.props.style).maxWidth;
        if (typeof mw === 'number' && mw <= MEASURE) { capped = true; break; }
      }
    }
    return { text, capped };
  }).filter((b) => b.text.length >= minLength);
}

const ALERT_ROWS = (): DB.AlertRow[] => [
  { id: 'w1', vehicle_id: FIX.vehicleId, device_id: FIX.deviceId, kind: 'agm_undercharge', severity: 'info', title: `${FIX.vehicleName}: AGM battery not reaching full charge`,
    body: 'A long body that explains, at length, what was measured and why the alert was raised, so it is a sentence of prose that must be capped.',
    created_at: NOW - 3600, acknowledged_at: null, snoozed_until: null, notified_at: null, resolved_at: null },
  { id: 'w2', vehicle_id: null, device_id: FIX.deviceId, kind: 'device_silent', severity: 'warn', title: 'The monitor has not been heard from',
    body: 'Nothing has arrived from the monitor for a while; this sentence is long enough to be prose that a reader reads.',
    created_at: NOW - 7200, acknowledged_at: null, snoozed_until: null, notified_at: null, resolved_at: null },
] as unknown as DB.AlertRow[];

const SCREENS: { name: string; scroll: string; el: () => React.ReactElement; before?: () => void }[] = [
  { name: 'Alerts', scroll: 'alerts-scroll', el: () => React.createElement(require('../src/app/(tabs)/alerts').default),
    before: () => { jest.spyOn(DB, 'listAlerts').mockImplementation(async () => ALERT_ROWS()); } },
  { name: 'Alerts (empty)', scroll: 'alerts-scroll', el: () => React.createElement(require('../src/app/(tabs)/alerts').default),
    before: () => { jest.spyOn(DB, 'listAlerts').mockImplementation(async () => []); } },
  { name: 'Settings', scroll: 'settings-scroll', el: () => React.createElement(require('../src/app/(tabs)/settings').default) },
  { name: 'Settings (anonymous)', scroll: 'settings-scroll', el: () => React.createElement(require('../src/app/(tabs)/settings').default),
    before: () => { account.current = { kind: 'anonymous', userId: 'u' }; } },
  { name: 'Account (linked)', scroll: 'account-scroll', el: () => React.createElement(require('../src/app/account').default) },
  { name: 'Account (anonymous)', scroll: 'account-scroll', el: () => React.createElement(require('../src/app/account').default),
    before: () => { account.current = { kind: 'anonymous', userId: 'u' }; } },
  { name: 'Export', scroll: 'export-scroll', el: () => React.createElement(require('../src/app/export').default) },
  { name: 'How', scroll: 'how-scroll', el: () => React.createElement(require('../src/app/how').default) },
];

beforeAll(() => {
  require('../src/app/(tabs)/alerts'); require('../src/app/(tabs)/settings'); require('../src/app/account'); require('../src/app/export');
  require('../src/app/how'); require('../src/ui/LoginScreen');
}, 120_000);
beforeEach(() => {
  resetFixture();
  account.current = { kind: 'linked', userId: 'u', email: 'a@b.c' };
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); }
  jest.restoreAllMocks();
});

describe.each(SCREENS)('$name at the QA widths', ({ scroll, el, before }) => {
  it('the reading column at every width; at 1032 every sentence capped at MEASURE; no testID lost across widths', async () => {
    let at390: Set<string> | null = null;
    for (const w of QA_WIDTHS) {
      setWindow(w, HEIGHT[w]);
      before?.();
      // eslint-disable-next-line no-await-in-loop
      const r = await render(el());
      const L = layoutFor(w, HEIGHT[w]);
      const s = scrollStyle(r, scroll);
      expect(s.maxWidth).toBe(CONTENT_MAX.reading + 2 * L.pad);
      expect(s.alignSelf).toBe('center');
      expect(s.paddingHorizontal).toBe(L.pad);
      const ids = testIDs(r);
      if (w === 390) at390 = ids;
      else for (const id of at390!) expect([w, id, ids.has(id)]).toEqual([w, id, true]);
      if (w === 1032) {
        expect(s.maxWidth).toBe(680 + 2 * 32);
        const prose = proseBlocks(r);
        expect(prose.length).toBeGreaterThan(0);
        expect(prose.filter((b) => !b.capped).map((b) => b.text)).toEqual([]);
      }
      jest.restoreAllMocks();
      jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    }
  });
});

/**
 * Spec D.1 item 6: a disclosure opened at one width is still open after the window crosses a breakpoint. The screen is
 * NOT unmounted between widths here, so a layout that remounted the card (a key or a parent that changes with the
 * width) would close it.
 */
describe('a disclosure stays open across width changes (no remount)', () => {
  const ORDER = [390, 744, 1032, 1376, 834, 390];
  async function mountAt390(el: React.ReactElement): Promise<ReactTestRenderer> {
    setWindow(390, HEIGHT[390]);
    await act(async () => { tree = TestRenderer.create(el); });
    await settle();
    return tree!;
  }
  const toggle = (r: ReactTestRenderer, id: string) => r.root.findAll((n) => n.props?.testID === id
    && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null)[0];
  async function crossWidths(r: ReactTestRenderer, id: string, body: string, atWidth?: (w: number) => void) {
    await act(async () => { toggle(r, id).props.onPress(); });
    expect(toggle(r, id).props.accessibilityState.expanded).toBe(true);
    for (const w of ORDER.slice(1)) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { setWindow(w, HEIGHT[w]); });
      // eslint-disable-next-line no-await-in-loop
      await settle();
      expect([w, toggle(r, id).props.accessibilityState.expanded]).toEqual([w, true]);
      expect([w, r.root.findAll((n) => (n.type as unknown) === 'Text').some((n) => textOf(n).includes(body))]).toEqual([w, true]);
      atWidth?.(w);
    }
  }

  it('Alerts: a card\'s Details', async () => {
    jest.spyOn(DB, 'listAlerts').mockImplementation(async () => ALERT_ROWS());
    const r = await mountAt390(React.createElement(require('../src/app/(tabs)/alerts').default));
    // The layout really re-rendered at each width (the buttons follow the reading width), and the card was kept.
    const direction = () => flat(r.root.findAll((n) => n.props?.testID === 'alerts-w1-actions' && typeof n.type === 'string')[0].props.style).flexDirection ?? 'column';
    expect(direction()).toBe('column');
    await crossWidths(r, 'alerts-w1-body-toggle', 'A long body that explains', (w) => expect([w, direction()]).toEqual([w, w === 390 ? 'column' : 'row']));
  });

  it('Settings: Technical info and Advanced', async () => {
    const r = await mountAt390(React.createElement(require('../src/app/(tabs)/settings').default));
    await act(async () => { toggle(r, 'settings-advanced-toggle').props.onPress(); });
    await crossWidths(r, 'settings-techinfo-toggle', 'simultaneous-sampling ADC');
    expect(toggle(r, 'settings-advanced-toggle').props.accessibilityState.expanded).toBe(true);
  });
});

describe('Login at the QA widths', () => {
  it('its column is never wider than 440 and carries the value line; every sentence capped at 1032; no testID lost', async () => {
    let at390: Set<string> | null = null;
    for (const w of QA_WIDTHS) {
      setWindow(w, HEIGHT[w]);
      // eslint-disable-next-line no-await-in-loop
      const r = await render(React.createElement(require('../src/ui/LoginScreen').default));
      const ids = testIDs(r);
      if (w === 390) { at390 = ids; expect(ids.size).toBeGreaterThan(3); } else for (const id of at390!) expect([w, id, ids.has(id)]).toEqual([w, id, true]);
      const col = r.root.findAll((n) => n.props?.testID === 'login-column' && typeof n.type === 'string')[0];
      expect(flat(col.props.style).maxWidth).toBe(LOGIN_CARD_MAX);
      expect(LOGIN_CARD_MAX).toBeLessThanOrEqual(440);
      expect(flat(col.props.style).alignSelf).toBe('center');
      const all = r.root.findAll((n) => (n.type as unknown) === 'Text').map((n) => textOf(n));
      expect(all).toContain(LOGIN_VALUE_LINE);
      expect(all).toContain('Sign in to see your vehicles');
      expect(all).toContain('Signing in brings back your vehicles and their history.');
      expect(all.join(' ')).not.toMatch(/Sign in to your batteries|crank history|cranks/);
      if (w === 1032) {
        // The scroll is centred vertically (spec A.8.9: vertically centred on medium and up).
        const sc = r.root.findAll((n) => n.props?.testID === 'login-scroll' && n.props?.contentContainerStyle != null)[0];
        expect(flat(sc.props.contentContainerStyle).justifyContent).toBe('center');
        // Inside the 440 column every sentence is capped already: the column is the cap.
        const prose = proseBlocks(r, 40);
        expect(prose.length).toBeGreaterThan(0);
        expect(prose.filter((b) => !b.capped).map((b) => b.text)).toEqual([]);
      }
    }
  });

  it('Show/Hide is a 44 x 44 target; the switch is a 44-pt link button; the sign-up note', async () => {
    const r = await render(React.createElement(require('../src/ui/LoginScreen').default));
    const show = r.root.findAll((n) => n.props?.testID === 'login-show-password' && typeof n.props?.onPress === 'function')[0];
    const st = flat(show.props.style);
    expect(st.width).toBeGreaterThanOrEqual(44);
    expect(st.height).toBeGreaterThanOrEqual(44);
    const sw = r.root.findAll((n) => n.props?.testID === 'login-switch' && n.props?.variant === 'link')[0];
    expect(sw.props.label).toBe('Create an account');
    const p = sw.findAll((n) => n.props?.accessibilityRole === 'button' && typeof n.props?.style === 'function')[0];
    expect(flat(p.props.style({ pressed: false })).minHeight).toBeGreaterThanOrEqual(44);
    await act(async () => { sw.props.onPress(); });
    const all = r.root.findAll((n) => (n.type as unknown) === 'Text').map((n) => textOf(n));
    expect(all).toContain('Your vehicles and their history are saved to this account, on any phone or iPad you sign in on.');
    expect(all).toContain('Create an account to get started');
    // Still no forgot-password, by design (LoginScreen.tsx header).
    expect(all.join(' ')).not.toMatch(/forgot/i);
  });
});

describe('Account: rows 44-46', () => {
  it('linked: the relabelled backup counts and the corrected foot note', async () => {
    const r = await render(React.createElement(require('../src/app/account').default));
    const labels = r.root.findAll((n) => typeof n.props?.label === 'string' && typeof n.props?.value === 'string').map((n) => n.props.label);
    expect(labels).toEqual(['Vehicles', 'Engine starts', 'Start graphs', 'Batteries', 'Resting readings', 'Readings']);
    const all = r.root.findAll((n) => (n.type as unknown) === 'Text').map((n) => textOf(n)).join(' ');
    expect(all).toContain('This app reads the monitor over Bluetooth and backs up what it reads, so it works without signal and catches up later. A monitor with WiFi set up can also send readings to your account directly.');
    expect(all).not.toContain('The monitor never talks to the cloud');
    expect(all).not.toMatch(/Resting reads|Log rows|\bCranks\b|\bGraphs\b/);
    expect(r.root.findAll((n) => n.props?.label === 'Sign out' && n.props?.variant === 'ghost')).toHaveLength(1);
  });

  it('not linked: the false "No password" caption is gone above the password field', async () => {
    account.current = { kind: 'anonymous', userId: 'u' };
    const r = await render(React.createElement(require('../src/app/account').default));
    const all = r.root.findAll((n) => (n.type as unknown) === 'Text').map((n) => textOf(n)).join(' ');
    expect(all).not.toContain('No password — there is nothing for this app to store or leak.');
    expect(r.root.findAll((n) => n.props?.placeholder === 'Choose a password' && typeof n.type === 'string')).toHaveLength(1);
  });
});

describe('Export: the date range is ChoiceChips', () => {
  it('one chip per range, Everything selected, and a tap selects another', async () => {
    const r = await render(React.createElement(require('../src/app/export').default));
    const chip = (v: string) => r.root.findAll((n) => n.props?.testID === `export-range-${v}` && n.props?.accessibilityRole === 'radio'
      && typeof n.props?.onPress === 'function')[0];
    for (const v of ['all', '7', '30', '90', '365']) expect(chip(v)).toBeDefined();
    expect(chip('all').props.accessibilityState).toEqual({ selected: true });
    await act(async () => { chip('30').props.onPress(); });
    expect(chip('30').props.accessibilityState).toEqual({ selected: true });
    expect(chip('all').props.accessibilityState).toEqual({ selected: false });
  });
});
