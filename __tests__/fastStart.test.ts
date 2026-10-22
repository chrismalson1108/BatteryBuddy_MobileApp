/**
 * F1 fast-start (OPEN_WORK E5 item 2): the fleet the phone computed last time is shown at once on launch,
 * marked as such, and replaced by the refresh behind it - through the REAL store over the real src/db.
 *
 * A "relaunch" is a fresh module registry (empty session caches, a new store) over the SAME SQLite
 * connection as the previous launch, so the fleet_cache row and every measurement survive it as they do on
 * a phone. The refresh behind the cached fleet is held open by gating vehicleHealth, so a test can look at
 * what is on screen before it lands.
 *
 * Labels: the 7402 run is an IN-SAMPLE REGRESSION PIN (the cached figures are identical to the ones the
 * refresh computed); everything else is synthetic.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';

jest.setTimeout(120_000);

const F7402 = '441d644f7402_20260925_20261002';
const T1 = 1_792_000_000;

let harnesses: StoreHarness[] = [];

function launch(nowS: number): StoreHarness {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(nowS * 1000);
  const h = loadStore();
  harnesses.push(h);
  return h;
}

/** A new app over the previous launch's database (the phone's file survives a restart; the JS does not). */
async function relaunch(prev: StoreHarness, nowS: number): Promise<StoreHarness> {
  const shared = await prev.DB.db();
  await prev.dispose();
  jest.setSystemTime(nowS * 1000);
  const h = loadStore();
  harnesses.push(h);
  jest.spyOn(h.fakes.sqlite, 'openDatabaseAsync').mockResolvedValue(shared);
  return h;
}

/** Hold every vehicleHealth call of this launch until release(); `fail` makes them reject instead. */
function gateHealth(opts: { fail?: Error } = {}) {
  const fh = require('../src/state/fleetHealth') as typeof import('../src/state/fleetHealth');
  const orig = fh.vehicleHealth;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let inFlight = 0;
  let maxInFlight = 0;
  const spy = jest.spyOn(fh, 'vehicleHealth').mockImplementation(async (a) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (opts.fail) throw opts.fail;
      await gate;
      return await orig(a);
    } finally { inFlight--; }
  });
  return { spy, release, maxInFlight: () => maxInFlight };
}

async function settle(n = 30) {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

async function seedSynthetic(h: StoreHarness, deviceId = '441d64aaaa01') {
  const vehicleId = await h.DB.createVehicle({ name: 'Car' });
  const batteryId = await h.DB.createBattery({ vehicle_id: vehicleId, chemistry: 0, rated_cca: 640, rated_ah: 50 });
  await h.DB.upsertDevice({ device_id: deviceId, vehicle_id: vehicleId, transport: 'ble', peripheral_id: 'p1', firmware: '0.31.2' });
  return { vehicleId, batteryId, deviceId };
}

afterEach(async () => {
  for (const h of harnesses) await h.dispose();
  harnesses = [];
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('launch: the cached fleet first, the refresh behind it', () => {
  test('7402: the fleet is on screen, as computed and marked as cached, before refreshFleet resolves; then replaced (in-sample regression pin)', async () => {
    const t1 = fixtureClockS(F7402);
    const h1 = launch(t1);
    await seedFixture(h1, F7402);
    await h1.useApp.getState().refreshFleet();
    const computed = h1.useApp.getState().fleet;
    expect(computed).toHaveLength(1);
    expect(computed[0].soh?.cranksSeen ?? 0).toBeGreaterThan(5);
    const row = await h1.DB.loadFleetCache();
    expect(row && row.computed_at_ms).toBe(t1 * 1000);

    const h2 = await relaunch(h1, t1 + 3600);
    const g = gateHealth();
    const done = h2.useApp.getState().init();
    await settle();
    let st = h2.useApp.getState();
    // On screen before the refresh: ready, the cached fleet, its time.
    expect(g.spy).toHaveBeenCalledTimes(1);
    expect(st.ready).toBe(true);
    expect(st.fleetCachedAt).toBe(t1 * 1000);
    expect(st.fleetRefreshError).toBeNull();
    // ⚠️ NOTHING DIFFERS: every figure, tier, range, reason, anchor and input exactly as refreshFleet computed it -
    // byte-equal through the codec, which tells NaN, -0, Infinity and an undefined field apart. (toStrictEqual
    // would also compare prototypes: node:sqlite hands rows over with a null prototype, a decoded row has
    // Object's. Not a figure.)
    const { encodeFleet, fleetCacheLine } = require('../src/state/fleetCache') as typeof import('../src/state/fleetCache');
    expect(encodeFleet(st.fleet)).toBe(encodeFleet(computed));
    expect(st.fleet).toEqual(computed);
    expect(Number.isNaN(st.fleet[0].soh!.soh)).toBe(true);
    expect(fleetCacheLine(st, Date.now())).toMatch(/^Updating… \(as of (\d{1,2} [A-Z][a-z]{2} )?\d\d:\d\d\)$/);

    g.release();
    await done;
    st = h2.useApp.getState();
    expect(st.fleetCachedAt).toBeNull();
    expect(fleetCacheLine(st, Date.now())).toBeNull();
    expect(st.fleet).not.toBe(computed);
    expect(st.fleet[0].vehicle.id).toBe(computed[0].vehicle.id);
    // And the cache now holds this launch's refresh.
    expect((await h2.DB.loadFleetCache())!.computed_at_ms).toBe((t1 + 3600) * 1000);
  });

  test('no cache (a first launch): nothing is shown until the refresh lands, as before', async () => {
    const h = launch(T1);
    await seedSynthetic(h);
    const g = gateHealth();
    const done = h.useApp.getState().init();
    await settle();
    expect(h.useApp.getState().ready).toBe(false);
    expect(h.useApp.getState().fleet).toEqual([]);
    expect(h.useApp.getState().fleetCachedAt).toBeNull();
    g.release();
    await done;
    expect(h.useApp.getState().ready).toBe(true);
    expect(h.useApp.getState().fleet).toHaveLength(1);
    expect(h.useApp.getState().fleetCachedAt).toBeNull();
  });

  test('an invalid cache is not shown: the launch waits for the refresh (JS_BUILD changed)', async () => {
    const h1 = launch(T1);
    await seedSynthetic(h1);
    await h1.useApp.getState().refreshFleet();
    const row = (await h1.DB.loadFleetCache())!;
    await h1.DB.saveFleetCache({ ...row, js_build: row.js_build - 1 });
    const h2 = await relaunch(h1, T1 + 60);
    const g = gateHealth();
    const done = h2.useApp.getState().init();
    await settle();
    expect(h2.useApp.getState().ready).toBe(false);
    expect(h2.useApp.getState().fleet).toEqual([]);
    g.release();
    await done;
    expect(h2.useApp.getState().fleet).toHaveLength(1);
  });

  test('the alert rows are read fresh at launch, not from the cache', async () => {
    const h1 = launch(T1);
    const { vehicleId, deviceId } = await seedSynthetic(h1);
    await h1.useApp.getState().refreshFleet();
    expect(h1.useApp.getState().fleet[0].openAlerts).toBe(0);
    // Raised after the cache was written (the app killed before its refresh).
    await h1.DB.raiseAlert({ vehicle_id: vehicleId, device_id: deviceId, kind: 'low_soc', severity: 'warn', title: 't', body: 'b' });
    const h2 = await relaunch(h1, T1 + 60);
    const g = gateHealth();
    const done = h2.useApp.getState().init();
    await settle();
    const st = h2.useApp.getState();
    expect(st.fleetCachedAt).toBe(T1 * 1000);
    expect(st.alerts.map((a) => a.kind)).toEqual(['low_soc']);
    expect([st.fleet[0].openAlerts, st.fleet[0].worstSeverity]).toEqual([1, 'warn']);
    g.release();
    await done;
  });
});

describe('a refresh that fails behind the cached fleet', () => {
  test('keeps the "as of" time and says the refresh failed; a later refresh clears both', async () => {
    const h1 = launch(T1);
    await seedSynthetic(h1);
    await h1.useApp.getState().refreshFleet();
    const h2 = await relaunch(h1, T1 + 60);
    const g = gateHealth({ fail: new Error('malformed row') });
    await h2.useApp.getState().init();
    const st = h2.useApp.getState();
    expect(st.fleetCachedAt).toBe(T1 * 1000);
    expect(st.fleetRefreshError).toMatch(/malformed row/);
    expect(st.startupError).toMatch(/malformed row/);
    expect(st.fleet).toHaveLength(1);
    const { fleetCacheLine } = require('../src/state/fleetCache') as typeof import('../src/state/fleetCache');
    expect(fleetCacheLine(st, Date.now())).toMatch(/^Could not update\. Showing figures as of (\d{1,2} [A-Z][a-z]{2} )?\d\d:\d\d\.$/);
    g.spy.mockRestore();
    await h2.useApp.getState().refreshFleet();
    expect(h2.useApp.getState().fleetCachedAt).toBeNull();
    expect(h2.useApp.getState().fleetRefreshError).toBeNull();
  });
});

describe('alerts are never evaluated from the cached fleet', () => {
  test('runAlertPass refreshes first; when that fails it judges nothing', async () => {
    const h1 = launch(T1);
    await seedSynthetic(h1);
    await h1.useApp.getState().refreshFleet();
    const h2 = await relaunch(h1, T1 + 60);
    const g = gateHealth({ fail: new Error('boom') });
    await h2.useApp.getState().init();
    expect(h2.useApp.getState().fleetCachedAt).not.toBeNull();
    const kinds = jest.spyOn(h2.DB, 'listOpenAlertKinds');
    const cranks = jest.spyOn(h2.DB, 'listCranks');
    await expect(h2.store.runAlertPass()).resolves.toBe(0);
    expect(kinds).not.toHaveBeenCalled();
    expect(cranks).not.toHaveBeenCalled();
    expect(h2.useApp.getState().alertsCheckedAt).toBeNull();

    // Once the refresh can land, the pass runs - on the fresh fleet.
    g.spy.mockRestore();
    let cachedWhenJudged: number | null | undefined;
    kinds.mockImplementation(async () => { cachedWhenJudged = h2.useApp.getState().fleetCachedAt; return []; });
    await h2.store.runAlertPass();
    expect(kinds).toHaveBeenCalled();
    expect(cachedWhenJudged).toBeNull();
  });
});

describe('refreshFleet runs one at a time and never hands a caller an older refresh', () => {
  test('calls made during a refresh share ONE later refresh, which sees what was written before them', async () => {
    const h = launch(T1);
    await seedSynthetic(h);
    const g = gateHealth();
    const a = h.useApp.getState().refreshFleet();
    await settle(5);
    // Written while the first refresh is mid-flight, then refreshed: the caller must see it.
    await h.DB.createVehicle({ name: 'Second car' });
    const b = h.useApp.getState().refreshFleet();
    const c = h.useApp.getState().refreshFleet();
    expect(c).toBe(b);
    expect(g.spy).toHaveBeenCalledTimes(1);
    g.release();
    await a;
    await b;
    expect(g.spy).toHaveBeenCalledTimes(2);
    expect(g.maxInFlight()).toBe(1);
    expect(h.useApp.getState().fleet.map((f) => f.vehicle.name).sort()).toEqual(['Car', 'Second car']);
  });

  test('a call made in the gap after the running refresh settles joins the queued one (no overlap)', async () => {
    // a.then(...) runs after a's .finally has cleared the running refresh but BEFORE the queued chain has
    // started its refresh: the microtask gap. Synthetic.
    const h = launch(T1);
    await seedSynthetic(h);
    const g = gateHealth();
    const a = h.useApp.getState().refreshFleet();
    await settle(5);
    const b = h.useApp.getState().refreshFleet();
    let inGap: Promise<void> | undefined;
    const d = a.then(() => { inGap = h.useApp.getState().refreshFleet(); return inGap; });
    g.release();
    await d;
    await b;
    expect(inGap).toBe(b);
    expect(g.spy).toHaveBeenCalledTimes(2);
    expect(g.maxInFlight()).toBe(1);
  });

  test('a failure with another refresh queued behind it does not say "Could not update" meanwhile', async () => {
    // Synthetic: a cached fleet on screen, a refresh that fails while a second one is queued. The line must
    // keep saying "Updating…" (an update IS under way); the queued refresh then decides it.
    const h = launch(T1);
    await seedSynthetic(h);
    const fh = require('../src/state/fleetHealth') as typeof import('../src/state/fleetHealth');
    const orig = fh.vehicleHealth;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let calls = 0;
    let errorWhenQueuedStarted: string | null | undefined;
    let queuedFails = false;
    jest.spyOn(fh, 'vehicleHealth').mockImplementation(async (arg) => {
      calls++;
      if (calls === 1) { await gate; throw new Error('first fails'); }
      errorWhenQueuedStarted = h.useApp.getState().fleetRefreshError;
      if (queuedFails) throw new Error('queued fails too');
      return orig(arg);
    });
    h.useApp.setState({ fleetCachedAt: T1 * 1000 - 60_000, fleetRefreshError: null });
    const a = h.useApp.getState().refreshFleet();
    await settle(5);
    const b = h.useApp.getState().refreshFleet();
    release();
    await expect(a).rejects.toThrow('first fails');
    await b;
    expect(errorWhenQueuedStarted).toBeNull();
    expect(h.useApp.getState().fleetRefreshError).toBeNull();
    expect(h.useApp.getState().fleetCachedAt).toBeNull();

    // And when the queued refresh fails too, IT records the failure beside the cached fleet.
    h.useApp.setState({ fleetCachedAt: T1 * 1000 - 60_000, fleetRefreshError: null });
    queuedFails = true;
    await expect(h.useApp.getState().refreshFleet()).rejects.toThrow('queued fails too');
    expect(h.useApp.getState().fleetRefreshError).toMatch(/queued fails too/);
    expect(h.useApp.getState().fleetCachedAt).toBe(T1 * 1000 - 60_000);
  });

  test('a failed refresh does not block the next one', async () => {
    const h = launch(T1);
    await seedSynthetic(h);
    const g = gateHealth({ fail: new Error('first fails') });
    const a = h.useApp.getState().refreshFleet();
    const b = h.useApp.getState().refreshFleet();
    await expect(a).rejects.toThrow('first fails');
    g.spy.mockRestore();
    await expect(b).resolves.toBeUndefined();
    expect(h.useApp.getState().fleet).toHaveLength(1);
  });
});
