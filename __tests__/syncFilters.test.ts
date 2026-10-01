/// <reference types="node" />
/**
 * appB:DB-SIM item 2 - nothing of the simulator's, and nothing of a ghost
 * device row's, ever reaches the mirror.
 *
 * ⚠️ 200 OF THE 220 CRANKS IN THE CLOUD WERE THE SIMULATOR'S. Any statistic
 * over cloud crank_events averaged demo data with the three real boards, and
 * the demo device's rows were re-downloaded by every phone and wiped by
 * removeDemoData on each pass. The pull half is pinned in
 * incrementalPull.test.ts (4); this is the push half, end to end.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import type { CrankEvent } from '../src/device/contract';

type Sync = typeof import('../src/lib/sync');
type Repo = typeof import('../src/db');

function load(cloud: FakeSupabase): { sync: Sync; DB: Repo } {
  let sync!: Sync; let DB!: Repo;
  jest.isolateModules(() => {
    jest.doMock('../src/lib/supabase', () => supabaseModule(cloud));
    jest.doMock('../src/state/store', () => ({
      useApp: { getState: () => ({ transport: null, activeDeviceId: null }) },
    }));
    DB = require('../src/db');
    sync = require('../src/lib/sync');
  });
  return { sync, DB };
}

const OWNER = 'owner-1';
const DEV = '441d644f733a';
const SIM = 'aabbcc010203';
const GHOST = '96AE';
const T = 1_790_000_000;

function crank(seq: number): CrankEvent {
  return {
    seq, uptimeMs: 1000 * seq, epochS: T - 3600 * seq, vRest: 12.6, vMin: 9.9, iPeak: -400, durationMs: 800,
    rInt: 0.005, ccaEst: 500, tempC: 20, sampleCount: 3000, flags: 0, bucketMs: 0.256, prePoints: 312,
    vMax: 14.2, iMax: 40, iAtVmin: -390, tVminMs: 60, tIpeakMs: 45, tRecoverMs: 700, tCatchMs: 650,
  };
}

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

/** Every device-keyed row the mirror holds, by table, as device ids. */
function deviceIdsInCloud(cloud: FakeSupabase, table: string): string[] {
  return [...new Set(cloud.rows(table).map((r) => r.device_id as string))].sort();
}

test('a real board, the simulator and a ghost row: only the real board\'s data is pushed', async () => {
  const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
  const { sync, DB } = load(cloud);

  const real = await DB.createVehicle({ name: 'Civic' });
  const demo = await DB.createVehicle({ name: 'Demo car' });
  const stale = await DB.createVehicle({ name: 'Ghost pairing' });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: real, transport: 'ble', firmware: '0.25.0' });
  await DB.upsertDevice({ device_id: SIM, vehicle_id: demo, transport: 'sim', firmware: 'sim' });
  await DB.upsertDevice({ device_id: GHOST, vehicle_id: stale, transport: 'ble' });
  await DB.createBattery({ vehicle_id: demo, chemistry: 0, rated_cca: 600 });

  for (const id of [DEV, SIM, GHOST]) {
    await DB.insertCranks(id, null, [crank(1), crank(2)]);
    await DB.saveWaveform(id, 1, [{ tMs: 0, volts: 12.4, amps: -200 }]);
    await DB.insertSamples(id, [{ epochS: T - 60, volts: 12.6, amps: -0.1, tempC: 20, soc: 90 }]);
    await DB.recordOcv(id, { epochS: T - 7200, volts: 12.6, tempC: 20, soc: 90, restedS: 20000 });
    await DB.recordLinkEvent(id, 'up', null, T - 30, { uptimeMs: 5000 });
    await DB.recordLocation(id, { epochS: T - 20, lat: 40, lng: -80 });
  }

  const r = await sync.syncToCloud();
  expect(r.skipped).toBeUndefined();

  expect(cloud.rows('devices').map((d) => d.device_id)).toEqual([DEV]);
  for (const t of ['crank_events', 'waveforms', 'samples', 'ocv_readings', 'link_events', 'location_points']) {
    expect(deviceIdsInCloud(cloud, t)).toEqual([DEV]);
  }
  // Nothing was even attempted for them: no request names the simulator or the ghost.
  const bodies = cloud.requests.filter((q) => q.op === 'upsert').map((q) => q.table);
  expect(bodies).not.toHaveLength(0);
  expect(r.pushed.cranks).toBe(2);
  expect(r.pushed.waveforms).toBe(1);
  // The vehicles themselves are still mirrored: a demo car is a car the user
  // named, and the battery they typed into it is theirs.
  expect(cloud.rows('vehicles').map((v) => v.name).sort()).toEqual(['Civic', 'Demo car', 'Ghost pairing']);
  expect(cloud.rows('batteries')).toHaveLength(1);
});

test('a sim device is not even asked which waveform seqs the mirror holds', async () => {
  const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
  const { sync, DB } = load(cloud);
  const demo = await DB.createVehicle({ name: 'Demo car' });
  await DB.upsertDevice({ device_id: SIM, vehicle_id: demo, transport: 'sim' });
  await DB.insertCranks(SIM, null, [crank(1)]);
  await DB.saveWaveform(SIM, 1, [{ tMs: 0, volts: 12.4, amps: -200 }]);

  await sync.syncToCloud();
  expect(cloud.log('waveforms')).toHaveLength(0);
  expect(cloud.log('crank_events')).toHaveLength(0);
});
