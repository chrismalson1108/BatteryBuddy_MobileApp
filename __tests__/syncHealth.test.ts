/**
 * Luke-feedback audit #26: a failed sync was silent outside the zero-cranks
 * empty state, and "Updated just now" came from last_seen_at, which connect
 * writes before any download has happened.
 */
import { lastSyncFailed, staleSyncLine, staleSyncShort } from '../src/domain/syncHealth';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';

const NOW = 1_790_000_000;

describe('staleSyncLine', () => {
  test('nothing to say when the newest attempt succeeded, or none failed', () => {
    expect(staleSyncLine(null, NOW)).toBeNull();
    expect(staleSyncLine({ okAt: NOW - 60, failedAt: null }, NOW)).toBeNull();
    expect(staleSyncLine({ okAt: NOW - 60, failedAt: NOW - 3600 }, NOW)).toBeNull();
  });

  test('a failure after the last good sync names both', () => {
    const h = { okAt: NOW - 2 * 86400, failedAt: NOW - 300 };
    expect(lastSyncFailed(h)).toBe(true);
    expect(staleSyncLine(h, NOW)).toBe('Last sync failed 5m ago - data shown is from the last good sync, 2d ago.');
    expect(staleSyncShort(h, NOW)).toBe('Last sync failed 5m ago');
  });

  test('a failure with no good sync on record', () => {
    expect(staleSyncLine({ okAt: null, failedAt: NOW - 10 }, NOW)).toBe('Last sync failed just now - data shown may be out of date.');
  });
});

/* ---------------------------------------------------------------------- */

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 20) { for (let i = 0; i < n; i++) await tick(); }
const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };

let h: StoreHarness;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  FakeTransport.reset();
  h = loadStore();
});
afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

const healthOf = async (s: StoreHarness) => ({
  okAt: (await s.DB.syncWatermark('device:sync_ok_at', FAKE_DEVICE_ID)) || null,
  failedAt: (await s.DB.syncWatermark('device:sync_failed_at', FAKE_DEVICE_ID)) || null,
});

test('a failed sync is recorded, and the next good one clears it', async () => {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
  await h.useApp.getState().connectTo(BLE, null);
  await settle();
  // The connect's own sync went through.
  expect((await healthOf(h)).okAt).toBeGreaterThan(0);
  expect(lastSyncFailed(await healthOf(h))).toBe(false);

  let fail = true;
  fake.on('listCranks', () => { if (fail) throw new Error('Reading crank events timed out'); return []; });
  jest.setSystemTime(Date.now() + 5000);
  await expect(h.useApp.getState().sync()).rejects.toThrow(/timed out/);
  expect(lastSyncFailed(await healthOf(h))).toBe(true);

  jest.setSystemTime(Date.now() + 5000);
  fail = false;
  await h.useApp.getState().sync();
  expect(lastSyncFailed(await healthOf(h))).toBe(false);
});
