/**
 * E46 P5 (spec A.9 rows 2, 3a and 56, C.7 "Layout"): the root layout's titles and the crash screen.
 *
 * The crash screen is rendered in both themes: it follows the theme (no hard-coded #111), says the data is safe and
 * where the error went, and keeps the raw message one tap away under "Details". The source checks pin what other
 * suites scan this file for, so a P5 edit can never drop them.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import * as fs from 'fs';
import * as path from 'path';

jest.mock('../src/state/store', () => ({ useApp: Object.assign(() => async () => {}, { getState: () => ({}) }) }));
jest.mock('../src/lib/tripTracker', () => ({ forgetRoutes: jest.fn() }));
jest.mock('../src/state/linkKeeper', () => ({ forgetLinkTarget: jest.fn(), resumeLinkTargets: jest.fn() }));
jest.mock('../src/lib/useAskOnceThereIsAReason', () => ({ useAskOnceThereIsAReason: () => {} }));
jest.mock('../src/lib/crashCapture', () => ({ installCrashCapture: jest.fn() }));
const mockLogError = jest.fn();
jest.mock('../src/lib/eventLog', () => ({ logError: (...a: unknown[]) => mockLogError(...a) }));
jest.mock('../src/lib/supabase', () => ({ supabase: () => null, isCloudConfigured: () => false }));
jest.mock('../src/ui/LoginScreen', () => ({ __esModule: true, default: () => null }));
jest.mock('expo-router', () => ({ Stack: Object.assign(() => null, { Screen: () => null }) }));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
let mockScheme: 'light' | 'dark' = 'light';
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => mockScheme }));

import { darkTheme, lightTheme } from '../src/ui/theme';

const SRC = fs.readFileSync(path.join(__dirname, '../src/app/_layout.tsx'), 'utf8');
const flat = (s: unknown) => (StyleSheet.flatten(s as any) ?? {}) as Record<string, any>;
function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children ?? null);
}
const host = (tree: ReactTestRenderer, id: string) =>
  tree.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string')[0];

describe('_layout.tsx titles (A.9 rows 2 and 3a)', () => {
  test('"Engine start" and "Engine starts" before the screens set their own; the retired words are gone', () => {
    expect(SRC).toMatch(/<Stack\.Screen name="crank\/\[id\]" options=\{\{ title: 'Engine start' \}\} \/>/);
    expect(SRC).toMatch(/<Stack\.Screen name="history\/\[id\]" options=\{\{ title: 'Engine starts' \}\} \/>/);
    expect(SRC).not.toMatch(/title: 'Crank event'/);
    expect(SRC).not.toMatch(/title: 'History'/);
  });

  test('what other suites scan this file for is intact', () => {
    // uiFixesB54.test.ts (frozen).
    expect(SRC).toMatch(/<Stack\.Screen name="\(tabs\)" options=\{\{ headerShown: false, title: 'Back' \}\} \/>/);
    // signInFlow.test.ts.
    expect(SRC).toMatch(/SIGNED_OUT[\s\S]{0,120}disconnectByUser\(\)/);
    // developerScreen.test.tsx.
    expect(SRC).not.toMatch(/developer-terminal/);
    // F0's LayoutRoot, once inside each of the three SafeAreaProviders.
    expect(SRC.match(/<SafeAreaProvider><LayoutRoot>/g)).toHaveLength(3);
    expect(SRC.match(/<\/LayoutRoot><\/SafeAreaProvider>/g)).toHaveLength(3);
    // The modals are still modals (page sheets on an iPad).
    expect(SRC).toMatch(/name="connect" options=\{\{ title: 'Add a monitor', presentation: 'modal' \}\}/);
    expect(SRC).toMatch(/name="commission" options=\{\{ title: 'Set up battery', presentation: 'modal' \}\}/);
    expect(SRC).toMatch(/name="scan" options=\{\{ title: 'Scan battery label', presentation: 'modal' \}\}/);
  });

  test('the crash screen has no hard-coded colour', () => {
    const start = SRC.indexOf('export function ErrorBoundary');
    const end = SRC.indexOf('export default function RootLayout');
    const crash = SRC.slice(start, end);
    expect(crash).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(SRC).not.toMatch(/'#111'/);
  });
});

describe.each([['light', lightTheme], ['dark', darkTheme]] as const)('the crash screen in %s mode (A.9 row 56)', (scheme, theme) => {
  let tree: ReactTestRenderer;
  const retry = jest.fn();
  beforeEach(async () => {
    mockScheme = scheme;
    mockLogError.mockClear();
    const { ErrorBoundary } = require('../src/app/_layout');
    await act(async () => {
      tree = TestRenderer.create(<ErrorBoundary error={new Error('Cannot read property x of undefined')} retry={retry} />);
    });
  });
  afterEach(async () => { await act(async () => { tree.unmount(); }); });

  test('themed: the screen, the words and the [Try again] button use the theme\'s tokens', () => {
    expect(flat(host(tree, 'crash-screen').props.style).backgroundColor).toBe(theme.bg);
    const button = host(tree, 'crash-retry');
    expect(flat(button.props.style).backgroundColor).toBe(theme.accent);
    expect(flat(button.props.style).minHeight).toBeGreaterThanOrEqual(44);
    const label = tree.root.findAll((n) => typeof n.type === 'string' && n.children?.includes?.('Try again'))[0];
    expect(flat(label.props.style).color).toBe(theme.onAccent);
  });

  test('says the data is safe and where the error is, and keeps the raw message behind Details', async () => {
    const text = () => textOf(tree.toJSON());
    expect(text()).toContain('Something went wrong');
    expect(text()).toContain('This screen hit an error. Your data is safe, and the error is saved in Settings › Advanced › Problems & events.');
    expect(text()).not.toContain('Cannot read property x of undefined');
    const toggle = tree.root.findAll((n) => n.props?.testID === 'crash-details-toggle' && typeof n.props?.onPress === 'function')[0];
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    await act(async () => { toggle.props.onPress(); });
    expect(text()).toContain('Cannot read property x of undefined');
    // Still recorded, once.
    expect(mockLogError).toHaveBeenCalledTimes(1);
    expect(mockLogError.mock.calls[0][1]).toMatchObject({ code: 'screen.crashed', severity: 'error' });
  });
});
