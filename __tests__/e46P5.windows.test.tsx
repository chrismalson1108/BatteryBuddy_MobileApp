/**
 * E46 P5 (spec A.3.1 "modal 560", A.3.2 "Modals", C.7, D.1): Add a monitor, Set up battery and Scan at the five QA
 * widths. Each renders at 390, 744, 834, 1032 and 1376; every testID it has at 390 is still there at every other
 * width; and its content column is never wider than 560 (MODAL_CONTENT_MAX), with the pad of the SHEET's own size
 * class once the sheet has measured itself (an iPad page sheet is narrower than its window).
 *
 * This file renders as the iOS Simulator does (expo-device: not a device), so Add a monitor has no Bluetooth radio:
 * the Expo Go / Simulator explanation is checked here, and only in __DEV__. Add a monitor WITH a radio (the monitor
 * cards, signal words and no dBm) at the five widths is in e46P5Setup.test.tsx, which mocks the BLE scanner.
 *
 * ⚠️ A RENDER IN JEST IS NOT THE SCREEN ON AN iPAD. There is no layout engine: the sheet's real width, the keyboard
 * and the pinned action row are spec D.2's simulator captures.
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
  ensureSession: async () => null,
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
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({}));
jest.mock('react-native-maps', () => ({}));
const mockCam = { granted: true, canAskAgain: true, status: 'granted' };
/** What useCameraPermissions reports: granted by default; a test may set it to null (checking) or a refusal. */
let mockPerm: typeof mockCam | null = mockCam;
let mockCameraProps: any = null;
jest.mock('expo-camera', () => ({
  CameraView: (p: any) => { mockCameraProps = p; return null; },
  useCameraPermissions: () => [mockPerm, jest.fn(), jest.fn(async () => mockPerm)],
}));
jest.mock('expo-haptics', () => ({ notificationAsync: jest.fn(), NotificationFeedbackType: { Success: 0 } }));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import { MODAL_CONTENT_MAX, layoutFor } from '../src/ui/layout';
import { resetPushGuard } from '../src/ui/nav';
import { FIX, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { QA_WIDTHS, setWindow } from '../test-utils/window';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };
const HEIGHT: Record<number, number> = { 390: 844, 744: 1133, 834: 1194, 1032: 1376, 1376: 1032 };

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
async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  mounted.add(tree!);
  await settle();
  expect(tree!.toJSON()).not.toBeNull();
  return tree!;
}
function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children ?? null);
}
const flat = (s: unknown) => (StyleSheet.flatten(s as any) ?? {}) as Record<string, any>;
const testIDs = (tree: ReactTestRenderer) => new Set(tree.root.findAll((n) => typeof n.props?.testID === 'string')
  .map((n) => n.props.testID as string));
/** The first scroll container (its contentContainerStyle is the sheet column). */
const scroller = (tree: ReactTestRenderer) => {
  const hits = tree.root.findAll((n) => n.props?.contentContainerStyle != null);
  if (!hits.length) throw new Error('no scroll container');
  return hits[0];
};
/** The content width a column style gives inside a sheet `sheetW` wide. */
const contentIn = (style: Record<string, any>, sheetW: number) =>
  Math.min(sheetW, style.maxWidth) - 2 * style.paddingHorizontal;

beforeAll(async () => {
  for (const m of ['../src/app/connect', '../src/app/commission', '../src/app/scan']) require(m);
  resetFixture();
  await seedDatabase(DB);
}, 120_000);
beforeEach(() => { resetFixture(); setParams({}); resetPushGuard(); mockPerm = mockCam; mockCameraProps = null; });
afterEach(async () => { await unmountAll(); });

type Case = { name: string; params: Record<string, string>; mod: string; go?: (t: ReactTestRenderer) => Promise<void> };
const pressLabel = async (t: ReactTestRenderer, label: string) => {
  const c = t.root.findAll((n) => n.props?.label === label && typeof n.props?.onPress === 'function')[0];
  await act(async () => { await c.props.onPress(); });
  await settle();
};
const CASES: Case[] = [
  { name: 'Add a monitor', params: {}, mod: '../src/app/connect' },
  { name: 'Set up battery: vehicle step', params: { deviceId: FIX.deviceId }, mod: '../src/app/commission' },
  { name: 'Set up battery: battery step', params: { deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' }, mod: '../src/app/commission' },
  {
    name: 'Set up battery: details step', params: { deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' }, mod: '../src/app/commission',
    go: (t) => pressLabel(t, 'Next'),
  },
];

describe.each(CASES)('$name at the QA widths', ({ params, mod, go }) => {
  test('renders at every width, keeps every testID it has at 390, and its content is never wider than 560', async () => {
    let at390: Set<string> | null = null;
    for (const w of QA_WIDTHS) {
      setWindow(w, HEIGHT[w]);
      setParams(params);
      if (mod.endsWith('commission')) {
        // A new vehicle (no vehicleId) needs a fleet without one to open at the vehicle step.
        if (!params.vehicleId) require('../test-utils/storeFixture').fixtureStore.setState({ fleet: [] });
      }
      const tree = await render(React.createElement(require(mod).default));
      if (go) await go(tree);
      const style = flat(scroller(tree).props.contentContainerStyle);
      const L = layoutFor(w, HEIGHT[w]);
      expect(style.maxWidth).toBe(MODAL_CONTENT_MAX + 2 * L.pad);
      expect(style.paddingHorizontal).toBe(L.pad);
      expect(style.alignSelf).toBe('center');
      expect(contentIn(style, w)).toBe(Math.min(w - 2 * L.pad, MODAL_CONTENT_MAX));
      expect(contentIn(style, w)).toBeLessThanOrEqual(560);
      const ids = testIDs(tree);
      if (!at390) at390 = ids;
      else for (const id of at390) expect(ids).toContain(id);
      resetFixture();
    }
    setWindow(390, 844);
  });
});

describe('measured from the sheet, not the window (spec A.3.1)', () => {
  test('at 1032 the content is 560; a 704-pt page sheet gets the medium pad, and its content is still <= 560', async () => {
    setWindow(1032, 1376);
    const tree = await render(React.createElement(require('../src/app/connect').default));
    let style = flat(scroller(tree).props.contentContainerStyle);
    expect(contentIn(style, 1032)).toBe(560);
    await act(async () => { scroller(tree).props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 704, height: 1200 } } }); });
    style = flat(scroller(tree).props.contentContainerStyle);
    expect(style.paddingHorizontal).toBe(24);
    expect(style.maxWidth).toBe(560 + 48);
    expect(contentIn(style, 704)).toBe(560);
    // A sheet narrower than the cap: the content is the sheet less its pad.
    await act(async () => { scroller(tree).props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } }); });
    style = flat(scroller(tree).props.contentContainerStyle);
    expect(style.paddingHorizontal).toBe(16);
    expect(contentIn(style, 390)).toBe(358);
    setWindow(390, 844);
  });

  test('Set up battery\'s pinned action row sits in the same column as the form', async () => {
    setWindow(1032, 1376);
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const tree = await render(React.createElement(require('../src/app/commission').default));
    const footer = tree.root.findAll((n) => n.props?.testID === 'commission-sheet-footer' && typeof n.type === 'string')[0];
    expect(footer).toBeDefined();
    const inner = flat(footer.props.children.props.style);
    expect(contentIn(inner, 1032)).toBe(560);
    // The Next button is in the pinned row, not in the scrolling form.
    const scroll = tree.root.findAll((n) => n.props?.testID === 'commission-sheet-scroll')[0];
    expect(scroll.findAll((n) => n.props?.label === 'Next')).toHaveLength(0);
    expect(footer.findAll((n) => n.props?.label === 'Next').length).toBeGreaterThan(0);
    setWindow(390, 844);
  });

  test('Scan: the camera is full-bleed, the panel over it is capped at 560; every testID at 390 is there at every width, before and after a scan', async () => {
    let at390: Set<string> | null = null;
    let scanned390: Set<string> | null = null;
    for (const w of QA_WIDTHS) {
      setWindow(w, HEIGHT[w]);
      const tree = await render(React.createElement(require('../src/app/scan').default));
      const ids = testIDs(tree);
      if (!at390) at390 = ids;
      else for (const id of at390) expect(ids).toContain(id);
      const panel = tree.root.findAll((n) => n.props?.testID === 'scan-panel' && typeof n.type === 'string')[0];
      const outer = flat(panel.props.style);
      expect(outer.left).toBe(0);
      expect(outer.right).toBe(0);
      const inner = flat(panel.props.children.props.style);
      expect(contentIn(inner, w)).toBeLessThanOrEqual(560);
      expect(contentIn(inner, w)).toBe(Math.min(w - 2 * layoutFor(w, HEIGHT[w]).pad, 560));
      // And the result a scan opens, with its Details row.
      await act(async () => { mockCameraProps.onBarcodeScanned({ type: 'ean13', data: '0012345678905' }); });
      await settle();
      const after = testIDs(tree);
      expect(after).toContain('scan-details-toggle');
      if (!scanned390) scanned390 = after;
      else for (const id of scanned390) expect(after).toContain(id);
    }
    setWindow(390, 844);
  });

  test('Scan\'s camera-access screens keep their 24-pt gutter at compact (it was `padding: space.xl`) and take the wider pad above it', async () => {
    const cases: Array<[typeof mockCam | null, string]> = [
      [null, 'scan-checking'],
      [{ granted: false, canAskAgain: true, status: 'denied' }, 'scan-permission'],
    ];
    for (const [perm, id] of cases) {
      for (const w of QA_WIDTHS) {
        setWindow(w, HEIGHT[w]);
        mockPerm = perm;
        const tree = await render(React.createElement(require('../src/app/scan').default));
        const view = tree.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string')[0];
        expect(view).toBeDefined();
        const st = flat(view.props.style);
        const gutter = Math.max(24, layoutFor(w, HEIGHT[w]).pad);
        expect(st.paddingHorizontal).toBe(gutter);
        expect(st.paddingVertical).toBe(24);
        expect(st.maxWidth).toBe(MODAL_CONTENT_MAX + 2 * gutter);
        expect(contentIn(st, w)).toBeLessThanOrEqual(560);
      }
    }
    setWindow(390, 844);
    mockPerm = mockCam;
  });
});

describe('a disclosure opened at one width stays open across a breakpoint (spec D.1 item 6)', () => {
  const expanded = (tree: ReactTestRenderer, id: string) =>
    tree.root.findAll((n) => n.props?.testID === id && typeof n.props?.onPress === 'function')[0].props.accessibilityState;
  const tapId = async (tree: ReactTestRenderer, id: string) => {
    const p = tree.root.findAll((n) => n.props?.testID === id && typeof n.props?.onPress === 'function')[0];
    await act(async () => { await p.props.onPress(); });
    await settle();
  };

  test('Set up battery: "More details" and "Why this matters", opened at 390, are still open at 1032 x 1376', async () => {
    setWindow(390, 844);
    setParams({ deviceId: FIX.deviceId, vehicleId: FIX.vehicleId, replace: '1' });
    const tree = await render(React.createElement(require('../src/app/commission').default));
    await pressLabel(tree, 'Next');
    await tapId(tree, 'commission-more-toggle');
    await tapId(tree, 'commission-type-why-toggle');
    expect(expanded(tree, 'commission-more-toggle')).toEqual({ expanded: true });
    expect(expanded(tree, 'commission-type-why-toggle')).toEqual({ expanded: true });
    expect(flat(scroller(tree).props.contentContainerStyle).paddingHorizontal).toBe(16);
    await act(async () => { setWindow(1032, 1376); });
    await settle();
    // The resize reached the screen (the column took the expanded pad), and nothing closed.
    expect(flat(scroller(tree).props.contentContainerStyle).paddingHorizontal).toBe(32);
    expect(expanded(tree, 'commission-more-toggle')).toEqual({ expanded: true });
    expect(expanded(tree, 'commission-type-why-toggle')).toEqual({ expanded: true });
    expect(textOf(tree.toJSON())).toContain('Capacity (Ah)');
    expect(textOf(tree.toJSON())).toContain('This is not cosmetic');
    setWindow(390, 844);
  });

  test('Scan: the result\'s "Details", opened at 390, is still open at 1032 x 1376', async () => {
    setWindow(390, 844);
    const tree = await render(React.createElement(require('../src/app/scan').default));
    await act(async () => { mockCameraProps.onBarcodeScanned({ type: 'ean13', data: '0012345678905' }); });
    await settle();
    await tapId(tree, 'scan-details-toggle');
    expect(expanded(tree, 'scan-details-toggle')).toEqual({ expanded: true });
    const result = () => flat(tree.root.findAll((n) => n.props?.testID === 'scan-result' && typeof n.type === 'string')[0].props.style);
    expect(result().paddingHorizontal).toBe(16);
    await act(async () => { setWindow(1032, 1376); });
    await settle();
    expect(result().paddingHorizontal).toBe(32);
    expect(expanded(tree, 'scan-details-toggle')).toEqual({ expanded: true });
    expect(textOf(tree.root.findAll((n) => n.props?.testID === 'scan-raw-code' && typeof n.type === 'string')[0])).toBe('0012345678905');
    setWindow(390, 844);
  });
});

describe('Add a monitor without a radio (the Simulator, Expo Go)', () => {
  test('the development-build explanation shows only in __DEV__; the plain title always', async () => {
    const C = require('../src/app/connect').default;
    let tree = await render(React.createElement(C));
    expect(textOf(tree.toJSON())).toContain('Bluetooth is not available here');
    expect(textOf(tree.toJSON())).toContain('development client');
    const g = globalThis as unknown as { __DEV__: boolean };
    const was = g.__DEV__;
    g.__DEV__ = false;
    try {
      tree = await render(React.createElement(C));
      const text = textOf(tree.toJSON());
      expect(text).toContain('Bluetooth is not available here');
      expect(text).not.toContain('development client');
      expect(text).not.toContain('Expo Go');
    } finally { g.__DEV__ = was; }
  });
});
