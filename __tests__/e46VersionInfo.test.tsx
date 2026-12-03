/**
 * OPEN_WORK E46 (F): which code is running, and whether a newer one is waiting.
 *
 * A fresh install of TestFlight build 11 runs its built-in October bundle (JS 50) for its whole first session; the
 * over-the-air update downloads meanwhile and runs only after a restart (expo-updates, Expo 57). On 2026-12-02 an
 * iPad signed in during that session. The login screen now says which build is about to sign in, Settings > About
 * names the TestFlight build the runtime belongs to, and a downloaded update says so.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const pending = { current: false };
jest.mock('expo-updates', () => ({
  isEmbeddedLaunch: false,
  updateId: 'fead2c5c-0000-4000-8000-000000000000',
  runtimeVersion: '1bacf11db6f11daec051038002060dba8c7e8e71',
  createdAt: new Date('2026-11-24T17:30:00Z'),
  useUpdates: () => ({ isUpdatePending: pending.current }),
}));
jest.mock('../src/lib/account', () => ({ signInWithPassword: jest.fn(), signUpWithPassword: jest.fn() }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import { testflightBuildFor, testflightLine, versionInfo } from '../src/lib/versionInfo';
import { JS_BUILD } from '../src/version';
import { UPDATE_PENDING_TEXT } from '../src/ui/UpdatePendingNotice';

const textOf = (node: any): string => node == null ? '' : typeof node === 'string' || typeof node === 'number' ? String(node)
  : Array.isArray(node) ? node.map(textOf).join(' ') : textOf(node.children ?? null);

describe('versionInfo', () => {
  test('runtime 1bacf11d is TestFlight build 11 and ed021139 is build 10; anything else is not guessed', () => {
    expect(testflightBuildFor('1bacf11db6f11daec051038002060dba8c7e8e71')).toBe(11);
    expect(testflightBuildFor('ED021139aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toBe(10);
    expect(testflightBuildFor('0123456789abcdef')).toBeNull();
    expect(testflightBuildFor(null)).toBeNull();
    expect(testflightBuildFor('1bac')).toBeNull();
  });

  test('reads the running update from expo-updates, and the build from version.ts', () => {
    const v = versionInfo();
    expect(v).toMatchObject({
      appVersion: '0.1.0', jsBuild: JS_BUILD, label: `Version 0.1.0 (build ${JS_BUILD})`,
      runtimeVersion: '1bacf11db6f11daec051038002060dba8c7e8e71', testflightBuild: 11,
      updateId: 'fead2c5c-0000-4000-8000-000000000000', isEmbeddedLaunch: false,
    });
    expect(v.updateCreatedAt?.toISOString()).toBe('2026-11-24T17:30:00.000Z');
    expect(testflightLine(v)).toBe('11 (runtime 1bacf11d)');
  });

  test('no native constants (a test, a dev client): nothing is claimed', () => {
    const v = versionInfo({});
    expect(v).toMatchObject({ runtimeVersion: null, testflightBuild: null, updateId: null, updateCreatedAt: null, isEmbeddedLaunch: false });
    expect(testflightLine(v)).toBe('unknown');
    expect(testflightLine(versionInfo({ runtimeVersion: 'abcdef0123' }))).toBe('unknown (runtime abcdef01)');
  });
});

describe('the login screen', () => {
  async function render() {
    const LoginScreen = require('../src/ui/LoginScreen').default;
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => { tree = TestRenderer.create(React.createElement(LoginScreen)); });
    return tree;
  }

  test('shows "Version 0.1.0 (build N)" in small text', async () => {
    pending.current = false;
    const tree = await render();
    const v = tree.root.findAll((n) => n.props?.testID === 'login-version' && typeof n.type !== 'string')[0];
    expect(textOf(v.children as any)).toBe(`Version 0.1.0 (build ${JS_BUILD})`);
    expect(tree.root.findAll((n) => n.props?.testID === 'update-pending-notice')).toHaveLength(0);
    await act(async () => { tree.unmount(); });
  });

  test('says when a downloaded update is waiting, before anyone signs in on the older code', async () => {
    pending.current = true;
    const tree = await render();
    const notice = tree.root.findAll((n) => n.props?.testID === 'update-pending-notice' && typeof n.type !== 'string')[0];
    expect(textOf(notice.children as any)).toContain(UPDATE_PENDING_TEXT);
    expect(UPDATE_PENDING_TEXT).toBe('An update is ready. Close and reopen BatteryBuddy to finish updating.');
    await act(async () => { tree.unmount(); });
  });
});
