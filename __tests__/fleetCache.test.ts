/**
 * F1: src/state/fleetCache.ts - the codec keeps every value a summary holds, the cache is refused whenever
 * it no longer describes what the phone holds, and the "as of" line.
 *
 * Labels: the two fixture round-trips are IN-SAMPLE REGRESSION PINS (the real summaries survive the codec
 * unchanged); everything else is synthetic.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';

jest.setTimeout(120_000);

type FC = typeof import('../src/state/fleetCache');
const T1 = 1_792_000_000;
let h: StoreHarness | null = null;
afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); jest.useRealTimers(); });

function start(nowS = T1): { h: StoreHarness; fc: FC } {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(nowS * 1000);
  h = loadStore();
  return { h, fc: require('../src/state/fleetCache') as FC };
}

describe('the codec', () => {
  test('keeps NaN, Infinity, -Infinity, -0, an undefined field and an undefined element; plain JSON does not', () => {
    const { fc } = start();
    const v = [{
      vehicle: { id: 'v1' }, battery: null, device: null,
      soh: { soh: NaN, hi: Infinity, lo: -Infinity, z: -0, gone: undefined, list: [1, undefined, NaN] },
    }] as any;
    const back = fc.decodeFleet(fc.encodeFleet(v))!;
    expect(Number.isNaN(back[0].soh!.soh)).toBe(true);
    expect((back[0].soh as any).hi).toBe(Infinity);
    expect((back[0].soh as any).lo).toBe(-Infinity);
    expect(Object.is((back[0].soh as any).z, -0)).toBe(true);
    expect('gone' in (back[0].soh as any)).toBe(true);
    expect((back[0].soh as any).gone).toBeUndefined();
    expect((back[0].soh as any).list).toHaveLength(3);
    expect((back[0].soh as any).list[1]).toBeUndefined();
    expect(back).toStrictEqual(v);
    // What plain JSON would have done: the unbanded SoH would come back as null.
    expect(JSON.parse(JSON.stringify(v))[0].soh.soh).toBeNull();
  });

  test('refuses what it cannot carry faithfully', () => {
    const { fc } = start();
    const base = { vehicle: { id: 'v1' }, battery: null, device: null };
    expect(() => fc.encodeFleet([{ ...base, x: new Date(0) } as any])).toThrow(/cannot encode/);
    expect(() => fc.encodeFleet([{ ...base, x: new Map() } as any])).toThrow(/cannot encode/);
    expect(() => fc.encodeFleet([{ ...base, x: () => 1 } as any])).toThrow(/cannot encode/);
  });

  test('a body that is not a list of summaries decodes to null', () => {
    const { fc } = start();
    for (const bad of ['', '{', '{}', 'null', '[1]', '[{"vehicle":{}}]', '[{"vehicle":{"id":"v"},"battery":1,"device":null}]',
      '[{"vehicle":{"id":"v"},"battery":null,"device":null,"x":{"__bbFleetCacheTag":"bogus"}}]']) {
      expect(fc.decodeFleet(bad)).toBeNull();
    }
  });

  test.each(['441d644f733a_20260929_20261020', '441d644f7402_20260925_20261002'])(
    '%s: the real summaries survive the round trip unchanged (in-sample regression pin)', async (name) => {
      const { h, fc } = start(fixtureClockS(name));
      await seedFixture(h, name);
      await h.useApp.getState().refreshFleet();
      const fleet = h.useApp.getState().fleet;
      const text = fc.encodeFleet(fleet);
      const back = fc.decodeFleet(text)!;
      expect(fc.encodeFleet(back)).toBe(text);
      expect(back).toEqual(fleet);
      // And it is what refreshFleet stored.
      expect((await h.DB.loadFleetCache())!.body).toBe(text);
    });
});

describe('loadFleetCache refuses a cache that no longer describes the phone', () => {
  async function seeded() {
    const s = start();
    const vehicleId = await s.h.DB.createVehicle({ name: 'Car' });
    const batteryId = await s.h.DB.createBattery({ vehicle_id: vehicleId, chemistry: 0, rated_cca: 640, rated_ah: 50 });
    await s.h.DB.upsertDevice({ device_id: '441d64aaaa01', vehicle_id: vehicleId, transport: 'ble', peripheral_id: 'p1', firmware: '0.31.2' });
    await s.h.useApp.getState().refreshFleet();
    expect(await s.fc.loadFleetCache()).not.toBeNull();
    return { ...s, vehicleId, batteryId };
  }

  test('unchanged: shown, with the time it was computed', async () => {
    const { fc } = await seeded();
    const c = (await fc.loadFleetCache())!;
    expect(c.computedAtMs).toBe(T1 * 1000);
    expect(c.summaries).toHaveLength(1);
  });

  test('a different JS_BUILD or summary format', async () => {
    const { h, fc } = await seeded();
    const row = (await h.DB.loadFleetCache())!;
    expect(await fc.loadFleetCache({ jsBuild: row.js_build + 1 })).toBeNull();
    await h.DB.saveFleetCache({ ...row, format: fc.FLEET_CACHE_FORMAT + 1 });
    expect(await fc.loadFleetCache()).toBeNull();
  });

  test('a corrupt body, or a time in the future', async () => {
    const { h, fc } = await seeded();
    const row = (await h.DB.loadFleetCache())!;
    await h.DB.saveFleetCache({ ...row, body: row.body.slice(0, row.body.length - 5) });
    expect(await fc.loadFleetCache()).toBeNull();
    await h.DB.saveFleetCache({ ...row, computed_at_ms: T1 * 1000 + fc.FLEET_CACHE_FUTURE_SLACK_MS + 1 });
    expect(await fc.loadFleetCache()).toBeNull();
    await h.DB.saveFleetCache(row);
    expect(await fc.loadFleetCache()).not.toBeNull();
  });

  test('a vehicle archived, removed, added or renamed', async () => {
    let s = await seeded();
    await s.h.DB.archiveVehicle(s.vehicleId);
    expect(await s.fc.loadFleetCache()).toBeNull();
    await h!.dispose();

    s = await seeded();
    await s.h.DB.deleteVehicle(s.vehicleId);
    expect(await s.fc.loadFleetCache()).toBeNull();
    await h!.dispose();

    s = await seeded();
    await s.h.DB.createVehicle({ name: 'Second car' });
    expect(await s.fc.loadFleetCache()).toBeNull();
    await h!.dispose();

    s = await seeded();
    jest.setSystemTime((T1 + 10) * 1000);
    await s.h.DB.updateVehicle(s.vehicleId, { name: 'Renamed' });
    expect(await s.fc.loadFleetCache()).toBeNull();
  });

  test('a battery replaced or re-rated', async () => {
    let s = await seeded();
    await s.h.DB.replaceBattery(s.vehicleId, { chemistry: 0, rated_cca: 700, rated_ah: 60 });
    expect(await s.fc.loadFleetCache()).toBeNull();
    await h!.dispose();

    s = await seeded();
    await s.h.DB.updateBattery(s.batteryId, { rated_cca: 600 });
    expect(await s.fc.loadFleetCache()).toBeNull();
  });

  test('a board swapped, updated or re-zeroed', async () => {
    let s = await seeded();
    await s.h.DB.upsertDevice({ device_id: '441d64aaaa01', firmware: '0.34.0' });
    expect(await s.fc.loadFleetCache()).toBeNull();
    await h!.dispose();

    s = await seeded();
    await s.h.DB.setDeviceZeroed('441d64aaaa01', true);
    expect(await s.fc.loadFleetCache()).toBeNull();
    await h!.dispose();

    s = await seeded();
    await s.h.DB.retireDevice('441d64aaaa01');
    await s.h.DB.upsertDevice({ device_id: '441d64bbbb02', vehicle_id: s.vehicleId, transport: 'ble', peripheral_id: 'p2' });
    expect(await s.fc.loadFleetCache()).toBeNull();
  });

  test('the same board re-paired under a new radio id (peripheral_id): a reconnect must not aim at the old one', async () => {
    const s = await seeded();
    await s.h.DB.upsertDevice({ device_id: '441d64aaaa01', transport: 'ble', peripheral_id: 'p1-repaired' });
    expect(await s.fc.loadFleetCache()).toBeNull();
  });

  test('a connect that only touches last_seen_at does not discard it (the screen says how old it is)', async () => {
    const s = await seeded();
    jest.setSystemTime((T1 + 600) * 1000);
    await s.h.DB.upsertDevice({ device_id: '441d64aaaa01', transport: 'ble' });
    expect(await s.fc.loadFleetCache()).not.toBeNull();
  });
});

describe('the "as of" line', () => {
  test('the time on the same local day, the date and time otherwise', () => {
    const { fc } = start();
    const at = new Date(2026, 9, 21, 9, 5).getTime();
    expect(fc.asOfText(at, new Date(2026, 9, 21, 23, 59).getTime())).toBe('09:05');
    expect(fc.asOfText(at, new Date(2026, 9, 22, 0, 1).getTime())).toBe('21 Oct 09:05');
  });

  test('only while the fleet is the cached one; a failed refresh says so and keeps the time', () => {
    const { fc } = start();
    const at = new Date(2026, 9, 21, 14, 5).getTime();
    const now = new Date(2026, 9, 21, 14, 7).getTime();
    expect(fc.fleetCacheLine({ fleetCachedAt: null, fleetRefreshError: null }, now)).toBeNull();
    expect(fc.fleetCacheLine({ fleetCachedAt: null, fleetRefreshError: 'x' }, now)).toBeNull();
    expect(fc.fleetCacheLine({ fleetCachedAt: at, fleetRefreshError: null }, now)).toBe('Updating… (as of 14:05)');
    expect(fc.fleetCacheLine({ fleetCachedAt: at, fleetRefreshError: 'disk I/O error' }, now)).toBe('Could not update. Showing figures as of 14:05.');
  });
});
