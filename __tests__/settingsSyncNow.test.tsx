/**
 * Settings > "Sync now" reports what the store's push SENT - and says so when
 * nothing new went up.
 *
 * ⚠️ THE BUTTON USED TO SAY "Everything new on this phone has been sent" ON
 * EVERY TAP (W1-091, W2-096, appA:APP-06 item 6). The push counts are rows
 * SENT (upsertChunked returns the payload size, not rows Postgres changed),
 * and on the paths with no watermark - OCV, and the overlap the samples and
 * rollups re-send on purpose - a run that changed nothing still sends rows.
 * Only two counts are exactly "new": cranks (past the crank watermark) and
 * traces (the seqs the mirror said it lacks). So those are the ones called
 * new; the windowed tables are reported as sent with the overlap stated; and a
 * run that sent none of them says nothing new was sent.
 */
import React from 'react';
import { Alert } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null,
  isCloudConfigured: () => true,
  signOutCloud: async () => {},
}));
jest.mock('../src/lib/sync', () => ({
  syncToCloud: jest.fn(async () => { throw new Error('the screen must not call syncToCloud itself'); }),
  isTransportFailure: () => false,
}));
jest.mock('../src/lib/account', () => ({ accountState: async () => ({ kind: 'linked', email: 'a@b.c' }) }));
jest.mock('../src/lib/export', () => ({ exportCsv: jest.fn(async () => null) }));
jest.mock('expo-updates', () => ({ isEmbeddedLaunch: true, updateId: null, createdAt: null }));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('expo-router', () => {
  const R = require('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    useRouter: () => router,
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
  };
});

import type { SyncResult } from '../src/lib/sync';
import { fixtureStore, resetFixture } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

const PUSHED_NONE: SyncResult['pushed'] = {
  vehicles: 0, batteries: 0, cranks: 0, rollups: 0, alerts: 0, waveforms: 0, samples: 0, ocv: 0,
};
const PULLED_NONE: SyncResult['pulled'] = { vehicles: 0, cranks: 0, waveforms: 0, ocv: 0, readings: 0, quality: 0 };

function result(pushed: Partial<SyncResult['pushed']>, skipped?: string): SyncResult {
  return { pushed: { ...PUSHED_NONE, ...pushed }, pulled: PULLED_NONE, ...(skipped ? { skipped } : {}) };
}

async function settle() {
  for (let i = 0; i < 6; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}

let tree: ReactTestRenderer | null = null;
let alert: jest.SpyInstance;

beforeAll(() => { require('../src/app/(tabs)/settings'); }, 60_000);

beforeEach(() => {
  resetFixture();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(async () => {
  alert.mockRestore();
  if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); }
});

/** Render Settings, press "Sync now" with a store push that records `r`, return the alert. */
async function pressSyncNow(apply: () => void): Promise<{ title: string; body: string; push: jest.Mock }> {
  const push = jest.fn(async () => { apply(); });
  fixtureStore.setState({ pushToCloud: push, lastPush: null });
  const S = require('../src/app/(tabs)/settings').default;
  await act(async () => { tree = TestRenderer.create(<S />); });
  await settle();
  const button = tree!.root.findAll((n) => n.props?.label === 'Sync now' && typeof n.props?.onPress === 'function')[0];
  expect(button).toBeDefined();
  await act(async () => { await button.props.onPress(); });
  expect(alert).toHaveBeenCalledTimes(1);
  const [title, body] = alert.mock.calls[0];
  return { title, body: body ?? '', push };
}

const recorded = (r: SyncResult) => () => fixtureStore.setState({
  lastPush: r, cloudError: r.skipped ?? null, cloudPending: !!r.skipped, cloudSyncedAt: Date.now(),
});

describe('Sync now', () => {
  test('goes through the store push, never a parallel syncToCloud', async () => {
    const { push } = await pressSyncNow(recorded(result({})));
    expect(push).toHaveBeenCalledTimes(1);
    expect(require('../src/lib/sync').syncToCloud).not.toHaveBeenCalled();
  });

  test('a push that sent nothing new says so', async () => {
    // vehicles/batteries/alerts are re-sent whole every run; they are not news.
    const { title, body } = await pressSyncNow(recorded(result({ vehicles: 1, batteries: 2, alerts: 3 })));
    expect(`${title} ${body}`).toMatch(/nothing new was sent/i);
    expect(`${title} ${body}`).not.toMatch(/Uploaded|Synced|Everything new/);
  });

  test('new cranks and traces are counted as new, per table', async () => {
    const { title, body } = await pressSyncNow(recorded(result({ cranks: 2, waveforms: 1 })));
    expect(title).toBe('Sent');
    expect(body).toContain('Sent 2 new crank records and 1 new crank trace');
    expect(body).not.toMatch(/Uploaded|Synced/);
  });

  test('windowed tables are reported as sent, with the overlap stated, never as new', async () => {
    const { body } = await pressSyncNow(recorded(result({ samples: 140, rollups: 3, ocv: 12 })));
    expect(body).toContain('No new cranks or crank traces');
    expect(body).toContain('140 log rows');
    expect(body).toContain('3 hourly summaries');
    expect(body).toContain('12 resting-voltage readings');
    expect(body).toMatch(/already in the cloud/);
    expect(body).not.toMatch(/new log row|new hourly|new resting/);
  });

  test('a skipped push reports why, and does not claim the cloud has everything', async () => {
    const { title, body } = await pressSyncNow(recorded(result({}, 'No cloud session')));
    expect(title).toBe('Not sent');
    expect(body).toContain('No cloud session');
    expect(body).not.toMatch(/nothing new was sent/i);
  });

  test('a push already in flight (the mutex returned) is not reported as sent', async () => {
    const { title } = await pressSyncNow(() => {});
    expect(title).toBe('Already sending');
  });

  test('a push in flight is named even when an earlier push left an error or a pending flag', async () => {
    // ⚠️ THE MUTEX RETURNING LEAVES lastPush, cloudError AND cloudPending AS THEY
    // WERE, so a tap during an in-flight push after an earlier failure reported
    // that OLD failure ("Not sent: ...", or "Waiting: no connection"). The store
    // now says a push is running (cloudPushing), and that is asked first.
    fixtureStore.setState({ cloudPushing: true, cloudError: 'an earlier failure', cloudPending: true } as any);
    const { title, push } = await pressSyncNow(() => {});
    expect(title).toBe('Already sending');
    expect(push).not.toHaveBeenCalled();
  });
});

/* ------------------------- Problems & events card ------------------------- */

describe('Problems & events (JS build 40)', () => {
  function textOf(node: any): string {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join(' ');
    return textOf(node.children ?? null);
  }

  test('Settings has the card at the bottom, counts new problems, and opens /problems', async () => {
    const DB = require('../src/db');
    await DB.insertAppEvent({
      id: 'p1', epoch_ms: Date.now() - 1000, category: 'cloud', severity: 'error', code: 'cloud.push_failed',
      message: 'Cloud sync failed: 400', detail: null, device_id: null, js_build: 40, firmware: null,
    });
    await DB.setSyncWatermark('problems:seen', '', 0);
    const S = require('../src/app/(tabs)/settings').default;
    await act(async () => { tree = TestRenderer.create(<S />); });
    await settle();
    // E46 (spec A.8.8 item 7): Problems & events is under Advanced, closed by default, after About.
    expect(textOf(tree!.toJSON())).not.toContain('Problems & events');
    // ... but the closed row still says something is new (spec A.2.3), calm, in textDim (decision 5, row 43).
    const closedNew = tree!.root.findAll((n) => n.props?.testID === 'settings-advanced-new' && typeof n.type === 'string')[0];
    expect(closedNew).toBeDefined();
    expect(textOf(closedNew.children as any).replace(/\s+/g, ' ')).toContain('1 new problem since you last looked');
    expect(require('react-native').StyleSheet.flatten(closedNew.props.style).color).toBe(require('../src/ui/theme').lightTheme.textDim);
    await openVehicleDisclosures(tree!);
    // Opened, the count is said once, inside.
    expect(tree!.root.findAll((n) => n.props?.testID === 'settings-advanced-new')).toHaveLength(0);
    // textOf joins JSX pieces with spaces ("1  new problem  since"), so collapse them.
    const text = textOf(tree!.toJSON()).replace(/\s+/g, ' ');
    expect(text).toContain('Problems & events');
    expect(text).toContain('1 new problem since you last looked');
    // The card sits at the bottom: below Sync (was "Cloud sync"), and since E46 below About too (spec A.8.8).
    expect(text.indexOf('Problems & events')).toBeGreaterThan(text.indexOf('App version'));
    expect(text.indexOf('Problems & events')).toBeGreaterThan(text.indexOf('Sync now'));
    // Row 43: the same words, no longer red.
    const fresh = tree!.root.findAll((n) => n.props?.testID === 'settings-problems-new' && typeof n.type === 'string')[0];
    expect(require('react-native').StyleSheet.flatten(fresh.props.style).color).toBe(require('../src/ui/theme').lightTheme.textDim);
    const open = tree!.root.findAll((n) => n.props?.label === 'Open problems & events' && typeof n.props?.onPress === 'function')[0];
    expect(open).toBeDefined();
    await act(async () => { open.props.onPress(); });
    expect(require('expo-router').useRouter().push).toHaveBeenCalledWith('/problems');
  });
});
