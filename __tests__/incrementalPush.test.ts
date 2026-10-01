/// <reference types="node" />
/**
 * appA:APP-06 - the push is incremental, and its watermarks cannot skip a row.
 *
 * ⚠️ THE FAILURE THIS GUARDS IS SILENT IN BOTH DIRECTIONS. Re-sending
 * everything cost about 245 MB/day of identical upserts (W2-125) and nothing
 * reported it; a watermark one second too high stops a row ever reaching the
 * mirror and nothing reports that either - the status line says "sent 0" and
 * means it. So each push re-reads an OVERLAP below its mark, sized by the one
 * mechanism that can land a row below the mark after it was set (the reboot
 * refetch for samples, deferred iOS fixes for locations), and advances the
 * mark only after the upsert resolved. These cases pin both halves: run 2
 * sends only the overlap, and a row that lands inside the overlap still goes.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { fakeRawState } from '../test-utils/fakeTransport';
import type { CrankEvent, WaveformPoint } from '../src/device/contract';
import { REBOOT_LOOKBACK_S } from '../src/domain/link';
import {
  SAMPLE_PUSH_OVERLAP_S, ESTIMATOR_PUSH_OVERLAP_S, LINK_PUSH_OVERLAP_S, LOCATION_PUSH_OVERLAP_S, pushSince,
} from '../src/domain/syncWindows';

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
const H = 3600;
/** "now" for every test: a fixed instant, so marks and windows are exact. */
const T = 1_790_000_000;

function crank(seq: number, epochS: number): CrankEvent {
  return {
    seq, uptimeMs: 1000 * seq, epochS, vRest: 12.6, vMin: 9.9, iPeak: -400, durationMs: 800,
    rInt: 0.005, ccaEst: 500, tempC: 20, sampleCount: 3000, flags: 0, bucketMs: 0.256, prePoints: 312,
    vMax: 14.2, iMax: 40, iAtVmin: -390, tVminMs: 60, tIpeakMs: 45, tRecoverMs: 700, tCatchMs: 650,
  };
}

function trace(n: number): WaveformPoint[] {
  return Array.from({ length: n }, (_, i) => ({ tMs: (i - 312) * 0.256, volts: 12.6 - (i % 50) * 0.01, amps: -(i % 400) }));
}

/** Rows SENT to `table` in requests logged after index `from`. */
function sentSince(cloud: FakeSupabase, table: string, from: number): number {
  return cloud.requests.slice(from).filter((r) => r.table === table && r.op === 'upsert' && !r.error)
    .reduce((n, r) => n + r.rows, 0);
}

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

/** A vehicle with a real board and three days of everything. */
async function seedThreeDays(DB: Repo) {
  const vid = await DB.createVehicle({ name: 'Civic' });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', firmware: '0.25.0' });
  await DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_cca: 600 });
  // Samples hourly for 72 h, the newest at T.
  await DB.insertSamples(DEV, Array.from({ length: 73 }, (_, i) => ({
    epochS: T - (72 - i) * H, volts: 12.5 + (i % 5) * 0.02, amps: -0.1, tempC: 20, soc: 90,
  })));
  // Estimator rows every 6 h (13), link events every 2 h (37), fixes every 12 h (7).
  for (let k = 0; k <= 12; k++) await DB.recordEstimatorState(DEV, fakeRawState({ flags: 0 }), T - (12 - k) * 6 * H);
  for (let k = 0; k <= 36; k++) {
    await DB.recordLinkEvent(DEV, k % 2 ? 'up' : 'down', null, T - (36 - k) * 2 * H, k % 2 ? { uptimeMs: 5_000_000 } : undefined);
  }
  for (let k = 0; k <= 6; k++) await DB.recordLocation(DEV, { epochS: T - (6 - k) * 12 * H, lat: 40 + k * 0.001, lng: -80 });
  await DB.insertCranks(DEV, null, [crank(1, T - 50 * H), crank(2, T - 2 * H)]);
  await DB.saveWaveform(DEV, 1, trace(40));
  await DB.saveWaveform(DEV, 2, trace(40));
  return vid;
}

describe('(1) a second run with nothing new sends only each table\'s overlap, and no waveform at all', () => {
  test('counts per table on run 2 against the fixture', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    await seedThreeDays(DB);

    const r1 = await sync.syncToCloud();
    expect(r1.skipped).toBeUndefined();
    expect(r1.pushed.samples).toBe(73);
    expect(r1.pushed.waveforms).toBe(2);
    expect(cloud.sentRows('estimator_state')).toBe(13);
    expect(cloud.sentRows('link_events')).toBe(37);
    expect(cloud.sentRows('location_points')).toBe(7);

    const mark = cloud.requests.length;
    const r2 = await sync.syncToCloud();
    expect(r2.skipped).toBeUndefined();

    // Waveforms: the mirror is asked which seqs it holds; both are there.
    expect(sentSince(cloud, 'waveforms', mark)).toBe(0);
    expect(r2.pushed.waveforms).toBe(0);
    // Samples: only rows inside SAMPLE_PUSH_OVERLAP_S of the mark, not the
    // 30-day window. listSamples is BETWEEN, inclusive at the lower bound, so
    // a 7 h overlap over hourly rows is the eight from T-7h to T.
    const sampleOverlapRows = Math.floor(SAMPLE_PUSH_OVERLAP_S / H) + 1;
    expect(r2.pushed.samples).toBe(sampleOverlapRows);
    expect(r2.pushed.samples).toBeLessThan(r1.pushed.samples);
    // Estimator and link events: one hour -> the newest row only.
    expect(sentSince(cloud, 'estimator_state', mark)).toBe(1);
    expect(sentSince(cloud, 'link_events', mark)).toBe(1);
    // Fixes: 24 h, exclusive at the mark minus overlap -> the two newest.
    expect(sentSince(cloud, 'location_points', mark)).toBe(2);
    // Cranks were already incremental and stay so.
    expect(r2.pushed.cranks).toBe(0);
    // And every row the mirror holds is one of the fixture's: nothing doubled.
    expect(cloud.rows('samples')).toHaveLength(73);
    expect(cloud.rows('estimator_state')).toHaveLength(13);
    expect(cloud.rows('link_events')).toHaveLength(37);
    expect(cloud.rows('location_points')).toHaveLength(7);
  });

  test('the overlap constants are what the counts above assume', () => {
    expect(ESTIMATOR_PUSH_OVERLAP_S).toBe(H);
    expect(LINK_PUSH_OVERLAP_S).toBe(H);
    expect(LOCATION_PUSH_OVERLAP_S).toBe(24 * H);
    expect(pushSince(1000, 100, 0)).toBe(900);
    expect(pushSince(1000, 100, 950)).toBe(950);   // never below the floor
    expect(pushSince(0, 100, 50)).toBe(50);        // nothing pushed yet: the floor alone
  });
});

describe('(2) a sample that lands inside the overlap after the mark was set still goes', () => {
  test('SAMPLE_PUSH_OVERLAP_S covers the reboot refetch, the one path that inserts below the mark', () => {
    // sampleFetchSince never asks the board for rows older than localMax -
    // REBOOT_LOOKBACK_S, and localMax >= the pushed mark, so no device-fetched
    // row can land below mark - overlap. Shrink this and a refetched hour is
    // lost from the mirror with "sent 0" on screen.
    expect(SAMPLE_PUSH_OVERLAP_S).toBeGreaterThanOrEqual(REBOOT_LOOKBACK_S);
  });

  test('a row inserted at mark - 5 h is pushed on the next run', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    await seedThreeDays(DB);
    await sync.syncToCloud();
    const mark = await DB.syncWatermark('samples', DEV);
    expect(mark).toBe(T);

    const late = mark - 5 * H + 1800;   // between two hourly rows, so it is new
    await DB.insertSamples(DEV, [{ epochS: late, volts: 11.9, amps: -30, tempC: 19, soc: 80 }]);
    await sync.syncToCloud();
    expect(cloud.rows('samples').find((s) => s.epoch_s === late)).toMatchObject({ volts: 11.9, amps: -30 });
  });
});

describe('(3) waveforms go up only when the mirror lacks them, and only once their summary is there', () => {
  test('a seq the cloud already holds is not re-sent; a missing one is', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    // Another phone already mirrored seq 2's trace (and both summaries).
    cloud.seed('crank_events', [1, 2].map((seq) => ({ owner_id: OWNER, device_id: DEV, seq, v_rest: 12.6, v_min: 9.9, i_peak: -400 })));
    cloud.seed('waveforms', [{ owner_id: OWNER, device_id: DEV, seq: 2, points: [[0, 12.6, 0]], n_points: 1 }]);
    const { sync, DB } = load(cloud);
    await seedThreeDays(DB);

    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();
    expect(r.pushed.waveforms).toBe(1);
    expect(cloud.rows('waveforms').map((w) => w.seq).sort()).toEqual([1, 2]);
    // The mirror's copy of seq 2 was left alone, not overwritten by ours.
    expect(cloud.rows('waveforms').find((w) => w.seq === 2)!.n_points).toBe(1);
  });

  test('a trace whose crank summary has not been pushed waits, so waveforms_crank_fk cannot fail', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    await seedThreeDays(DB);
    // Seq 3 has a trace but the crank summary push is refused this run.
    await DB.insertCranks(DEV, null, [crank(3, T - H)]);
    await DB.saveWaveform(DEV, 3, trace(40));
    cloud.fail('crank_events', 'upsert', 'new row violates row-level security policy for table "crank_events"');

    const r1 = await sync.syncToCloud();
    expect(r1.skipped).toMatch(/row-level security/);
    expect(cloud.rows('waveforms')).toHaveLength(0);
    expect(await DB.syncWatermark('cranks', DEV)).toBe(0);

    const r2 = await sync.syncToCloud();
    expect(r2.skipped).toBeUndefined();
    expect(r2.pushed.cranks).toBe(3);
    expect(cloud.rows('waveforms').map((w) => w.seq).sort()).toEqual([1, 2, 3]);
  });

  test('if the mirror cannot say which seqs it holds, the trace push is skipped and reported - never "it has everything"', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    await seedThreeDays(DB);
    cloud.inject({ table: 'waveforms', op: 'select', error: { message: 'canceling statement due to statement timeout', code: '57014' },
      when: (q) => q.columns === 'seq' });

    const r1 = await sync.syncToCloud();
    expect(r1.skipped).toMatch(/statement timeout/);
    expect(r1.pushed.waveforms).toBe(0);
    expect(cloud.rows('waveforms')).toHaveLength(0);
    // Everything else on the vehicle still went.
    expect(r1.pushed.samples).toBe(73);

    const r2 = await sync.syncToCloud();
    expect(r2.skipped).toBeUndefined();
    expect(r2.pushed.waveforms).toBe(2);
  });
});

describe('(4) a waveform request body is bounded by bytes, not only by rows', () => {
  test('12 traces of about 107 KB go up in requests of at most 1 MB each', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    const vid = await DB.createVehicle({ name: 'Civic' });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble' });
    const seqs = Array.from({ length: 12 }, (_, i) => i + 1);
    await DB.insertCranks(DEV, null, seqs.map((s) => crank(s, T - (13 - s) * H)));
    for (const s of seqs) await DB.saveWaveform(DEV, s, trace(4300));

    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();
    expect(r.pushed.waveforms).toBe(12);
    const reqs = cloud.log('waveforms', 'upsert');
    expect(reqs.length).toBeGreaterThanOrEqual(2);
    for (const q of reqs) expect(q.bytes).toBeLessThanOrEqual(1_000_000);
    const total = reqs.reduce((n, q) => n + q.bytes, 0);
    expect(total).toBeGreaterThan(1_000_000);   // i.e. one request would not have done
  });
});

describe('(5) link events past the 5000-row read are sent oldest-first across runs, none skipped', () => {
  test('5200 rows reach the mirror in two runs', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    const vid = await DB.createVehicle({ name: 'Civic' });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble' });
    const N = 5200;
    const d = await DB.db();
    await d.withTransactionAsync(async () => {
      for (let i = 0; i < N; i++) {
        await DB.recordLinkEvent(DEV, i % 2 ? 'up' : 'down', null, T - (N - i) * 120, i % 2 ? { uptimeMs: 60_000 * i } : undefined);
      }
    });

    const r1 = await sync.syncToCloud();
    expect(r1.skipped).toBeUndefined();
    expect(cloud.rows('link_events')).toHaveLength(5000);
    // The OLDEST 5000, so the mark moves and the rest follow.
    expect(Math.max(...cloud.rows('link_events').map((e) => e.epoch_s))).toBe(T - 201 * 120);

    await sync.syncToCloud();
    expect(cloud.rows('link_events')).toHaveLength(N);
    expect(new Set(cloud.rows('link_events').map((e) => `${e.epoch_s}/${e.event}`)).size).toBe(N);
  });
});

describe('a refused key-set group leaves its rows for the next run instead of marking them done', () => {
  test('estimator_state: the 0.28 group is refused, the mark stays, run 2 completes the series', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    const vid = await DB.createVehicle({ name: 'Civic' });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble' });
    await DB.recordEstimatorState(DEV, fakeRawState({ flags: 0 }), T - 120);
    await DB.recordEstimatorState(DEV, fakeRawState({ capacityAh: 64, parkRestIsNet: true, flags: 3, minFreeHeap: 100_000 }), T - 60);
    // The project's migrations lag the app: capacity_ah is unknown. Groups go
    // up in first-seen order, so the second estimator_state request is the
    // 0.28 row's (the fake decides an injection before it knows the columns).
    let nth = 0;
    cloud.inject({ table: 'estimator_state', op: 'upsert', when: () => ++nth === 2,
      error: { message: "Could not find the 'capacity_ah' column of 'estimator_state' in the schema cache", code: 'PGRST204' } });

    const r1 = await sync.syncToCloud();
    expect(r1.skipped).toMatch(/capacity_ah/);
    expect(cloud.rows('estimator_state').map((r) => r.read_at)).toEqual([T - 120]);
    expect(await DB.syncWatermark('estimator', DEV)).toBe(0);

    const r2 = await sync.syncToCloud();   // migration applied: the injection was consumed
    expect(r2.skipped).toBeUndefined();
    expect(cloud.rows('estimator_state').map((r) => r.read_at).sort()).toEqual([T - 120, T - 60]);
    expect(await DB.syncWatermark('estimator', DEV)).toBe(T - 60);
  });
});
