/**
 * A database that will not open is a visible, retryable failure - not an app
 * with no vehicles and no message.
 *
 * ⚠️ init() HAD NO FAILURE PATH. `await DB.db()` rejected at its first line
 * and the rejection went nowhere: ready stayed false, the fleet tab rendered
 * nothing, and "Add a monitor" then failed at upsertDevice with whatever
 * SQLite said. db() itself cached the rejected promise, so every later call
 * awaited the same failure and only a reinstall got the phone back
 * (appA:APP-15, W2-056). The verifier widened the scope: refreshFleet can
 * throw too, so the whole of init() is wrapped, not only the open.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

let h: StoreHarness;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  h = loadStore();
});

afterEach(async () => {
  await h.dispose();
  jest.useRealTimers();
});

describe('db() forgets a failed open', () => {
  test('the first call rejects and the second succeeds', async () => {
    h.fakes.sqlite.__failNextOpen(new Error('disk I/O error'));
    await expect(h.DB.db()).rejects.toThrow('disk I/O error');
    // Before: the same rejected promise, for ever.
    await expect(h.DB.db()).resolves.toBeDefined();
  });
});

describe('init() when the database will not open', () => {
  test('sets startupError, still becomes ready, and does not throw', async () => {
    h.fakes.sqlite.__failNextOpen(new Error('database is locked'));
    await expect(h.useApp.getState().init()).resolves.toBeUndefined();
    const st = h.useApp.getState();
    expect(st.startupError).toMatch(/database is locked/);
    expect(st.ready).toBe(true);
    expect(st.fleet).toEqual([]);
  });

  test("records that the OPEN failed, so the card may name the database", async () => {
    h.fakes.sqlite.__failNextOpen(new Error('database is locked'));
    await h.useApp.getState().init();
    expect(h.useApp.getState().startupPhase).toBe('open');
  });

  test('a failure AFTER a good open is recorded as loading, not as the database (re-audit round 2)', async () => {
    // ⚠️ THE CARD SAID "could not open its database" FOR ANY init() FAILURE.
    // refreshFleet makes ten awaited DB calls per vehicle; a malformed row
    // there threw after the open had succeeded and got the open's diagnosis.
    const spy = jest.spyOn(h.DB, 'listVehicles').mockRejectedValueOnce(new Error('malformed row'));
    await h.useApp.getState().init();
    const st = h.useApp.getState();
    expect(st.startupError).toMatch(/malformed row/);
    expect(st.startupPhase).toBe('load');
    expect(st.ready).toBe(true);
    spy.mockRestore();
    await h.useApp.getState().init();
    expect(h.useApp.getState().startupError).toBeNull();
    expect(h.useApp.getState().startupPhase).toBeNull();
  });

  test('a second init() succeeds and clears the error', async () => {
    h.fakes.sqlite.__failNextOpen(new Error('database is locked'));
    await h.useApp.getState().init();
    expect(h.useApp.getState().startupError).not.toBeNull();

    await h.useApp.getState().init();
    expect(h.useApp.getState().startupError).toBeNull();
    expect(h.useApp.getState().ready).toBe(true);
    // And the database really is open now.
    expect(await h.DB.listVehicles()).toEqual([]);
  });

  test('a retry does not register the lifecycle listeners twice', async () => {
    const { AppState } = require('react-native');
    const spy = jest.spyOn(AppState, 'addEventListener');
    h.fakes.sqlite.__failNextOpen(new Error('database is locked'));
    await h.useApp.getState().init();
    await h.useApp.getState().init();
    await h.useApp.getState().init();
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
