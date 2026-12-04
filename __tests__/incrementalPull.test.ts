/// <reference types="node" />
/**
 * appA:APP-07 - the restore is incremental, bounded by the local prune, and
 * skips the simulator, ghost ids and deleted vehicles.
 *
 * ⚠️ THE PULL WATERMARK IS synced_at, NOT THE ROW'S OWN EPOCH OR SEQ. A mark on
 * seq assumes local and remote are prefixes of each other, and on the case a
 * restore exists for they are not: a second phone that signed in late holds
 * recent cranks and none of the history, and "newer than my newest" skips the
 * archive in silence (the comment at the crank pull has said so for a while).
 * synced_at is the server's INSERT stamp, never bumped by an upsert, so a row
 * another phone adds later is caught whatever its seq - and a first pull, with
 * no mark, is still the full restore.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { hourFloor } from '../src/domain/plausibility';
import { SAMPLE_PULL_FLOOR_S } from '../src/domain/syncWindows';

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
const DEV = '441d644f733a';      // a real board, on the live vehicle
const DEV_GONE = '441d644f7402'; // a real board, on a DELETED vehicle
const SIM = 'aabbcc010203';      // the simulator
const GHOST = '96AE';            // an advert suffix once stored as a device id
const D = 86400;
const H = 3600;
const T = 1_790_000_000;

/** The clock both the fake server and Date.now read. */
let now = T;
let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { now = T; nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now * 1000); });
afterEach(() => nowSpy.mockRestore());

function cloudCrank(deviceId: string, seq: number, epochS: number, batteryId: string | null = 'bat-1') {
  return {
    owner_id: OWNER, device_id: deviceId, seq, battery_id: batteryId, epoch_s: epochS, uptime_ms: seq * 1000,
    v_rest: 12.6, v_min: 9.9, i_peak: -400, duration_ms: 800, r_int: 0.005, cca_est: 500, temp_c: 20,
    sample_count: 3000, flags: 0, bucket_ms: 0.256, pre_points: 312, v_max: 14.2, i_max: 40, i_at_vmin: -390,
    t_vmin_ms: 60, t_ipeak_ms: 45, t_recover_ms: 700, t_catch_ms: 650,
  };
}

/** The mirror as a second phone would find it. */
function seedCloud(): FakeSupabase {
  const cloud = new FakeSupabase({ userId: OWNER, clock: () => now * 1000 });
  cloud.seed('vehicles', [
    { id: 'veh-1', owner_id: OWNER, name: 'Civic', make: 'Honda', model: 'Civic', year: 2014, vin: null, plate: null,
      color: null, created_at: T - 30 * D, updated_at: T - 30 * D, archived_at: null, deleted_at: null },
    { id: 'veh-2', owner_id: OWNER, name: 'Sold', make: null, model: null, year: null, vin: null, plate: null,
      color: null, created_at: T - 60 * D, updated_at: T - 2 * D, archived_at: null, deleted_at: T - D },
  ]);
  cloud.seed('batteries', [{
    id: 'bat-1', owner_id: OWNER, vehicle_id: 'veh-1', device_id: DEV, chemistry: 0, rated_cca: 600, rated_ah: 60,
    reserve_capacity_min: null, group_size: null, brand: null, part_number: null, barcode_raw: null, date_code: null,
    manufactured_at: null, installed_at: T - 30 * D, removed_at: null, baseline_resistance: 0.0048,
    baseline_source: 'measured', notes: null, created_at: T - 30 * D, updated_at: T - 30 * D,
  }]);
  cloud.seed('devices', [
    { device_id: DEV, owner_id: OWNER, vehicle_id: 'veh-1', label: 'Civic monitor', firmware: '0.25.0', hardware: 'v1',
      transport: 'ble', last_seen_at: T - H, clock_epoch_s: null, clock_uptime_ms: null, created_at: T - 30 * D },
    { device_id: DEV_GONE, owner_id: OWNER, vehicle_id: 'veh-2', label: null, firmware: '0.22.0', hardware: 'v1',
      transport: 'ble', last_seen_at: T - 3 * D, created_at: T - 60 * D },
    { device_id: SIM, owner_id: OWNER, vehicle_id: null, label: 'Simulator', firmware: 'sim', hardware: 'sim',
      transport: 'sim', last_seen_at: T, created_at: T - 10 * D },
    { device_id: GHOST, owner_id: OWNER, vehicle_id: 'veh-1', label: null, firmware: null, hardware: null,
      transport: 'ble', last_seen_at: T - 5 * D, created_at: T - 5 * D },
  ]);
  cloud.seed('crank_events', [
    cloudCrank(DEV, 5, T - 3 * D), cloudCrank(DEV, 6, T - 2 * D), cloudCrank(DEV, 7, T - D),
    cloudCrank(DEV_GONE, 1, T - 20 * D, null), cloudCrank(DEV_GONE, 2, T - 19 * D, null),
    cloudCrank(SIM, 1, T - D, null), cloudCrank(SIM, 2, T - H, null),
  ]);
  cloud.seed('waveforms', [5, 6, 7].map((seq) => ({
    owner_id: OWNER, device_id: DEV, seq, n_points: 3, points: [[-0.256, 12.6, 0], [0, 12.4, -200], [0.256, 10.1, -400]],
  })));
  cloud.seed('samples', [
    { owner_id: OWNER, device_id: DEV, epoch_s: T - 40 * D, volts: 12.3, amps: -0.1, temp_c: 17, soc: 84 },   // past the prune
    // E46: inside the 30-day window every device now keeps (SAMPLE_RETENTION_S); past the old 14-day floor.
    { owner_id: OWNER, device_id: DEV, epoch_s: T - 20 * D, volts: 12.4, amps: -0.1, temp_c: 18, soc: 85 },
    { owner_id: OWNER, device_id: DEV, epoch_s: T - 13 * D, volts: 12.5, amps: -0.1, temp_c: 19, soc: 88 },
    { owner_id: OWNER, device_id: DEV, epoch_s: T - 2 * H, volts: 12.7, amps: -0.2, temp_c: 21, soc: 92 },
    { owner_id: OWNER, device_id: SIM, epoch_s: T - H, volts: 12.0, amps: 0, temp_c: 20, soc: 50 },
  ]);
  cloud.seed('sample_rollups', [
    { owner_id: OWNER, device_id: DEV, hour_s: hourFloor(T - 20 * D), v_min: 12.3, v_max: 12.5, v_avg: 12.4,
      a_min: -0.3, a_max: 0.1, a_avg: -0.1, temp_avg: 18, soc_avg: 85, n: 60 },
    { owner_id: OWNER, device_id: DEV, hour_s: hourFloor(T - 2 * H), v_min: 12.6, v_max: 12.8, v_avg: 12.7,
      a_min: -0.4, a_max: 0.2, a_avg: -0.2, temp_avg: 21, soc_avg: 92, n: 58 },
  ]);
  cloud.seed('ocv_readings', [
    { owner_id: OWNER, device_id: DEV, epoch_s: T - 10 * D, volts: 12.62, temp_c: 19, soc: 90, rested_s: 20000 },
    { owner_id: OWNER, device_id: DEV, epoch_s: T - 5 * D, volts: 12.58, temp_c: 18, soc: 86, rested_s: 18000 },
  ]);
  cloud.seed('estimator_state', [T - 2 * D, T - D, T - 2 * H].map((read_at) => ({
    owner_id: OWNER, device_id: DEV, read_at, anchored: true, trip_chg_as: 10, trip_dsg_as: -5, gains_chg: '[1]',
    gains_dsg: '[2]', last_ocv_volts: 12.6, last_ocv_temp_c: 19, last_ocv_epoch: T - 5 * D, last_ocv_rested_s: 18000,
    state_saved_at: read_at - 30, reboots: 3, rated_cca: 600, ocv_method: 1, ocv_v0: 12.7, ocv_v1: 12.65,
    ocv_v2: 12.62, ocv_extrapolated: 12.6, park_as: -100, park_seconds: 3600, park_rest_as: -50,
    park_rest_seconds: 1800, park_open: false,
  })));
  cloud.seed('location_points', [T - 2 * D, T - D, T - 2 * H].map((epoch_s, i) => ({
    owner_id: OWNER, device_id: DEV, epoch_s, lat: 40 + i * 0.01, lng: -80, accuracy_m: 5, speed_mps: 10, altitude_m: 200,
  })));
  cloud.seed('alerts', [{
    id: 'alert-1', owner_id: OWNER, vehicle_id: 'veh-1', device_id: DEV, kind: 'soc_low', severity: 'warning',
    title: 'Battery low', body: 'SoC 40 %', created_at: T - D, acknowledged_at: null, snoozed_until: null,
    notified_at: null, resolved_at: null,
  }]);
  return cloud;
}

const selectsOn = (cloud: FakeSupabase, table: string, from = 0) =>
  cloud.requests.slice(from).filter((r) => r.table === table && r.op === 'select');
const hasSyncedAtFilter = (f: string[]) => f.some((x) => x.startsWith('synced_at=gt.'));

async function localCounts(DB: Repo) {
  const d = await DB.db();
  const n = async (sql: string) => (await d.getFirstAsync<{ n: number }>(sql))!.n;
  return {
    cranks: await n('SELECT COUNT(*) n FROM crank_events'),
    waveforms: await n('SELECT COUNT(*) n FROM waveforms'),
    samples: await n('SELECT COUNT(*) n FROM samples'),
    rollups: await n('SELECT COUNT(*) n FROM sample_rollups'),
    ocv: await n('SELECT COUNT(*) n FROM ocv_readings'),
    estimator: await n('SELECT COUNT(*) n FROM estimator_state'),
    locations: await n('SELECT COUNT(*) n FROM location_points'),
    devices: await n('SELECT COUNT(*) n FROM devices'),
  };
}

describe('(1) a first pull is a full restore; a second with nothing new filters on synced_at and inserts nothing', () => {
  test('run 1 restores, run 2 re-reads only past the marks', async () => {
    const cloud = seedCloud();
    const { sync, DB } = load(cloud);

    const r1 = await sync.syncToCloud();
    expect(r1.skipped).toBeUndefined();
    expect(r1.pulled).toMatchObject({ vehicles: 1, cranks: 3, waveforms: 3, ocv: 2 });
    expect(r1.pulled.readings).toBeGreaterThan(0);   // S1: the restored samples and estimator rows repaint too
    const after1 = await localCounts(DB);
    expect(after1).toMatchObject({ cranks: 3, waveforms: 3, rollups: 2, ocv: 2, estimator: 3, locations: 3 });
    expect((await DB.listVehicles()).map((v) => v.name)).toEqual(['Civic']);
    expect((await DB.batteryHistory('veh-1'))[0]).toMatchObject({ id: 'bat-1', baseline_resistance: 0.0048 });
    // No mark yet, so none of the first reads carried a synced_at filter.
    for (const t of ['crank_events', 'samples', 'ocv_readings', 'sample_rollups']) {
      const sel = selectsOn(cloud, t).filter((q) => q.filters.includes(`device_id=eq.${DEV}`));
      expect(sel.length).toBeGreaterThan(0);
      for (const q of sel) expect(hasSyncedAtFilter(q.filters)).toBe(false);
    }

    now = T + 60;
    const mark = cloud.requests.length;
    const r2 = await sync.syncToCloud();
    expect(r2.skipped).toBeUndefined();
    expect(r2.pulled).toEqual({ vehicles: 0, cranks: 0, waveforms: 0, ocv: 0, readings: 0, quality: 0 });
    expect(await localCounts(DB)).toEqual(after1);
    for (const t of ['crank_events', 'samples', 'ocv_readings', 'sample_rollups']) {
      const sel = selectsOn(cloud, t, mark);
      expect(sel.length).toBeGreaterThan(0);
      for (const q of sel) expect(hasSyncedAtFilter(q.filters)).toBe(true);
    }
    // estimator_state and location_points have no synced_at: their own epoch, with a margin.
    expect(selectsOn(cloud, 'estimator_state', mark).every((q) => q.filters.some((f) => f.startsWith('read_at=gt.')))).toBe(true);
    expect(selectsOn(cloud, 'location_points', mark).every((q) => q.filters.some((f) => f.startsWith('epoch_s=gt.')))).toBe(true);
    // Waveform bodies: none requested, every seq is held.
    expect(selectsOn(cloud, 'waveforms', mark).filter((q) => q.columns === 'seq,points')).toHaveLength(0);
  });
});

describe('(2) the samples pull never reaches below the local prune floor', () => {
  test('a cloud sample older than the 30-day window is neither requested nor inserted; one 20 days old is (E46)', async () => {
    const cloud = seedCloud();
    const { sync, DB } = load(cloud);
    await sync.syncToCloud();
    const epochs = (await DB.listSamples(DEV, 0)).map((s) => s.epoch_s);
    expect(epochs).toEqual([T - 20 * D, T - 13 * D, T - 2 * H]);
    expect(epochs).not.toContain(T - 40 * D);
    const floor = hourFloor(T - SAMPLE_PULL_FLOOR_S);
    for (const q of selectsOn(cloud, 'samples')) expect(q.filters).toContain(`epoch_s=gte.${floor}`);
    // The cloud's window, the same on every device (E46), and the local prune's.
    expect(SAMPLE_PULL_FLOOR_S).toBe(30 * D);
  });
});

describe('(3) waveform bodies are fetched only for seqs this phone lacks', () => {
  test('seq 6 is already here: only 7 and 5 are requested, by seq, in a batch', async () => {
    const cloud = seedCloud();
    const { sync, DB } = load(cloud);
    await DB.saveWaveform(DEV, 6, [{ tMs: 0, volts: 12.4, amps: -200 }]);

    const r = await sync.syncToCloud();
    expect(r.pulled.waveforms).toBe(2);
    const bodies = selectsOn(cloud, 'waveforms').filter((q) => q.columns === 'seq,points');
    expect(bodies.length).toBeGreaterThan(0);
    for (const q of bodies) {
      const inFilter = q.filters.find((f) => f.startsWith('seq=in.'))!;
      expect(inFilter).toBeDefined();
      expect(inFilter).not.toMatch(/\b6\b/);
    }
    // The seq list is asked for without the bodies, which is what makes this cheap.
    expect(selectsOn(cloud, 'waveforms').some((q) => q.columns === 'seq')).toBe(true);
    expect([...(await DB.waveformSeqs(DEV))].sort()).toEqual([5, 6, 7]);
  });
});

describe('(4) the simulator, a ghost id and a deleted vehicle\'s board', () => {
  test('a remote device with transport sim gets no crank pull, and no device row', async () => {
    const cloud = seedCloud();
    const { sync, DB } = load(cloud);
    await sync.syncToCloud();
    for (const t of ['crank_events', 'samples', 'waveforms', 'ocv_readings', 'sample_rollups', 'estimator_state', 'location_points']) {
      expect(selectsOn(cloud, t).filter((q) => q.filters.includes(`device_id=eq.${SIM}`))).toHaveLength(0);
    }
    expect((await DB.listDevices()).map((d) => d.device_id).sort()).toEqual([DEV, DEV_GONE]);
    expect((await DB.listCranks(SIM, 10))).toHaveLength(0);
  });

  test('a 4-hex ghost row is not restored at all', async () => {
    const cloud = seedCloud();
    const { sync, DB } = load(cloud);
    await sync.syncToCloud();
    expect((await DB.listDevices()).find((d) => d.device_id === GHOST)).toBeUndefined();
    expect(selectsOn(cloud, 'crank_events').filter((q) => q.filters.includes(`device_id=eq.${GHOST}`))).toHaveLength(0);
  });

  test('a board on a deleted vehicle keeps its device row but none of its measurements are pulled', async () => {
    const cloud = seedCloud();
    const { sync, DB } = load(cloud);
    await sync.syncToCloud();
    expect((await DB.listDevices()).find((d) => d.device_id === DEV_GONE)).toMatchObject({ firmware: '0.22.0' });
    expect(selectsOn(cloud, 'crank_events').filter((q) => q.filters.includes(`device_id=eq.${DEV_GONE}`))).toHaveLength(0);
    expect(await DB.listCranks(DEV_GONE, 10)).toHaveLength(0);
    expect((await DB.listVehicles()).map((v) => v.id)).toEqual(['veh-1']);
  });
});

describe('(5) the prefix trap: a crank another phone adds later, with a LOWER seq, is still pulled', () => {
  test('seq 3 inserted after run 1 arrives on run 2', async () => {
    const cloud = seedCloud();
    const { sync, DB } = load(cloud);
    await sync.syncToCloud();
    expect(await DB.maxCrankSeq(DEV)).toBe(7);

    now = T + 120;   // the other phone's insert stamps synced_at after our mark
    cloud.seed('crank_events', [cloudCrank(DEV, 3, T - 10 * D)]);
    const r2 = await sync.syncToCloud();
    expect(r2.pulled.cranks).toBe(1);
    expect(await DB.getCrank(DEV, 3)).toMatchObject({ seq: 3, epochS: T - 10 * D });
  });

  test('an estimator row and a fix another phone adds later are pulled too, inside the margins', async () => {
    const cloud = seedCloud();
    const { sync, DB } = load(cloud);
    await sync.syncToCloud();
    now = T + 120;
    cloud.seed('estimator_state', [{ owner_id: OWNER, device_id: DEV, read_at: T - 30 * 60, anchored: false, trip_chg_as: 0,
      trip_dsg_as: 0, gains_chg: null, gains_dsg: null, last_ocv_volts: null, last_ocv_temp_c: null, last_ocv_epoch: null,
      last_ocv_rested_s: null, state_saved_at: null, reboots: 4, rated_cca: 600 }]);
    cloud.seed('location_points', [{ owner_id: OWNER, device_id: DEV, epoch_s: T - 10 * H, lat: 41, lng: -81,
      accuracy_m: null, speed_mps: null, altitude_m: null }]);
    await sync.syncToCloud();
    const c = await localCounts(DB);
    expect(c.estimator).toBe(4);
    expect(c.locations).toBe(4);
    expect(await DB.latestEstimatorState(DEV)).toMatchObject({ read_at: T - 30 * 60, anchored: 0, reboots: 4, flags: null });
  });
});

/* ------------------------------------------------------------------------- *
 * Build 41: the history every phone on the account recorded.
 *
 * ⚠️ link_events and app_events were pushed and never pulled, so on 2026-10-01
 * the PANICs Luke's phone recorded never reached Chris's Problems & events.
 * ------------------------------------------------------------------------- */
describe('build 41: link_events and app_events come down too, past a synced_at mark', () => {
  function withHistory(): FakeSupabase {
    const cloud = seedCloud();
    cloud.seed('link_events', [
      { owner_id: OWNER, device_id: DEV, epoch_s: T - H, event: 'up', reason: 'boot=PANIC uptime=1.5s',
        reset_reason: 4, uptime_ms: 1501, crash_flags: 135, loop_phase: 4, ble_phase: 0, sampler_phase: 7,
        bulk_op: 1, exc_pc: 1074812170, ds_since_connect: 74, ds_since_bulk: 51 },
      { owner_id: OWNER, device_id: DEV, epoch_s: T - H - 7, event: 'down', reason: 'link lost',
        reset_reason: null, uptime_ms: null, crash_flags: null, loop_phase: null, ble_phase: null,
        sampler_phase: null, bulk_op: null, exc_pc: null, ds_since_connect: null, ds_since_bulk: null },
    ]);
    cloud.seed('app_events', [
      { owner_id: OWNER, id: 'other-phone-1', epoch_ms: (T - H) * 1000, category: 'sync', severity: 'warning',
        code: 'sync.failed', message: 'Downloading from the board failed', detail: null, device_id: DEV,
        js_build: 40, firmware: '0.29.1' },
    ]);
    return cloud;
  }

  test('a second phone gets the other phone\'s restarts (with the crash report) and problem log', async () => {
    const cloud = withHistory();
    const { sync, DB } = load(cloud);
    await sync.syncToCloud();
    const links = await DB.listAllLinkEvents(0);
    expect(links).toHaveLength(2);
    expect(links.find((l) => l.event === 'up')).toMatchObject({ reset_reason: 4, crash_flags: 135, sampler_phase: 7 });
    const events = await DB.listAppEvents();
    expect(events.map((e) => e.id)).toContain('other-phone-1');
  });

  test('run 2 asks past the synced_at mark and duplicates nothing', async () => {
    const cloud = withHistory();
    const { sync, DB } = load(cloud);
    await sync.syncToCloud();
    const before = cloud.requests.length;
    now += H;
    await sync.syncToCloud();
    expect(selectsOn(cloud, 'link_events', before).every((r) => hasSyncedAtFilter(r.filters))).toBe(true);
    expect(selectsOn(cloud, 'app_events', before).every((r) => hasSyncedAtFilter(r.filters))).toBe(true);
    expect(await DB.listAllLinkEvents(0)).toHaveLength(2);
    expect((await DB.listAppEvents()).filter((e) => e.id === 'other-phone-1')).toHaveLength(1);
  });
});
