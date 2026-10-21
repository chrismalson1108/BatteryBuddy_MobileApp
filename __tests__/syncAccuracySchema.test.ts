/// <reference types="node" />
/**
 * The accuracy-batch columns and tables through the sync (B1.3), against a
 * project WITH supabase/migrations/20261021000000 and against one WITHOUT it.
 *
 * ⚠️ THE APP MUST KEEP WORKING ON TODAY'S CLOUD SCHEMA. The migration is pushed
 * at release; until then a single unknown column refuses a whole estimator,
 * crank or calibration request, the sync reports a failure every minute, and
 * reportDurableToDevice never runs. So the sync probes for data_annotations
 * and sends the new columns and tables only when it is there.
 *
 * The fake accepts every table and column (schema drift is
 * cloudSchemaDrift.test.ts's job), so "without the migration" is said
 * explicitly by refusing the probe as Postgres would. The fake runs no
 * triggers: guard_annotation_update is pinned as text in schemaV22.test.ts.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { fakeRawState } from '../test-utils/fakeTransport';
import { annotationId, KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, type DqAnnotation } from '../src/domain/dataQuality';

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
const T = 1_792_300_000;
const MISSING = { message: 'relation "public.data_annotations" does not exist', code: '42P01' };

let clock: jest.SpyInstance<number, []>;
beforeEach(() => { clock = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => clock.mockRestore());

/** A paired board with one of everything the batch touches. */
async function phone(cloud: FakeSupabase) {
  const p = load(cloud);
  const { DB } = p;
  const vid = await DB.createVehicle({ name: 'Camry' });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', firmware: '0.34.0' });
  await DB.createBattery({ vehicle_id: vid, device_id: DEV, rated_cca: 640, rated_cca_source: 'label', rating_standard: 'SAE' });
  await DB.recordEstimatorState(DEV, { ...fakeRawState({ flags: 0x11 }), anchorByte: 0x0f } as any, T - 120);
  await DB.recordDeviceCalibration(DEV, { ratedCca: 640, calibratedAt: 0, voltsCalibrated: false, zeroed: true,
    zeroTempC: 21, shuntMicroOhm: 100, vGainPpm: 0, vOffsetUv: 0, itcCountsPerC: 77, shuntVerified: false,
    zeroForced: false, selfCurrentSet: true } as any, T - 100);
  await DB.recordOcv(DEV, { epochS: T - 7200, volts: 12.61, tempC: 19, soc: 0.86, restedS: 43_200, socMethod: 'bci-v1' }, 0);
  await DB.insertCranks(DEV, null, [{
    seq: 5, uptimeMs: 5, epochS: T - 3600, vRest: 12.6, vMin: 10.1, iPeak: -420, durationMs: 700, rInt: 0.0052,
    ccaEst: 610, tempC: 19, sampleCount: 200, flags: 6, bucketMs: null, prePoints: 0, vMax: null, iMax: null,
    iAtVmin: -400, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
  }]);
  await DB.setCaptureRev(DEV, 5, 3, 'timeline');
  await DB.insertTempReference({ device_id: DEV, epoch_s: T - 50, case_c: 18.5, method: 'ir-thermometer', note: null });
  return { ...p, vid };
}

const columnsOf = (cloud: FakeSupabase, table: string) =>
  [...new Set(cloud.log(table, 'upsert').filter((r) => !r.error).flatMap((r) => r.columns!.split(',')))].sort();

describe('a project WITH 20261021000000', () => {
  test('the new columns and both new tables go up, with values', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync } = await phone(cloud);
    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();

    expect(cloud.rows('estimator_state')[0]).toMatchObject({ flags: 0x11, anchor_byte: 0x0f, firmware: '0.34.0' });
    expect(cloud.rows('device_calibration')[0]).toMatchObject({ itc_counts_per_c: 77, shunt_verified: false,
      zero_forced: false, self_current_set: true });
    expect(cloud.rows('ocv_readings')[0]).toMatchObject({ soc_method: 'bci-v1', firmware: '0.34.0' });
    expect(cloud.rows('crank_events')[0]).toMatchObject({ capture_rev: 3, capture_rev_source: 'timeline' });
    expect(cloud.rows('batteries')[0]).toMatchObject({ rated_cca_source: 'label', rating_standard: 'SAE' });
    expect(cloud.rows('temp_references')).toEqual([expect.objectContaining({ owner_id: OWNER, device_id: DEV, epoch_s: T - 50, case_c: 18.5 })]);

    // The known faults for this board went up as analysis rows, with their params as JSON,
    // and the open frozen-sensor continuation as the detector row it is (review finding 2).
    const anns = cloud.rows('data_annotations');
    const seeded = anns.filter((a) => a.source === 'analysis');
    expect(seeded.length).toBe(KNOWN_ANNOTATIONS.filter((k) => k.device_id === DEV).length);
    expect(anns.filter((a) => a.source !== 'analysis').map((a) => [a.id, a.source, a.to_s]))
      .toEqual(KNOWN_CONTINUATIONS.filter((c) => c.device_id === DEV)
        .map((c) => [annotationId(c.device_id, c.kind, c.from_s), 'detector', null]));
    expect(anns.every((a) => a.owner_id === OWNER && a.device_id === DEV)).toBe(true);
    expect(anns.find((a) => a.kind === 'CLOCK_SHIFTED')!.params).toEqual({ offset_s: 261 });

    // Second run: confirmed, so no second probe; nothing unchanged is re-sent past its overlap.
    const before = cloud.requests.length;
    await sync.syncToCloud();
    const probes = cloud.requests.slice(before).filter((q) => q.table === 'data_annotations' && q.op === 'select' && q.columns === 'id');
    expect(probes).toEqual([]);
  });

  test('a retraction on one phone reaches another; a temp reference and the calibration series restore', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const a = await phone(cloud);
    const owner: DqAnnotation = {
      id: annotationId(DEV, 'INSTALL_CHANGE', T - 500), device_id: DEV, kind: 'INSTALL_CHANGE', from_s: T - 500, to_s: null,
      source: 'owner', detector: null, detector_version: null, params: null, note: 'moved the ground strap',
      retracted_at: null, created_at: T - 400, updated_at: T - 400,
    };
    await a.DB.upsertAnnotation(owner);
    await a.sync.syncToCloud();
    await a.DB.retractAnnotation(owner.id, T - 10);
    await a.sync.syncToCloud();
    expect(cloud.rows('data_annotations').find((x) => x.id === owner.id)).toMatchObject({ retracted_at: T - 10 });

    const b = load(cloud);
    await b.sync.syncToCloud();
    const got = (await b.DB.listAnnotations(DEV, { includeRetracted: true })).find((x) => x.id === owner.id);
    expect(got).toMatchObject({ source: 'owner', retracted_at: T - 10, note: 'moved the ground strap' });
    expect(await b.DB.listAnnotations(DEV)).not.toContainEqual(expect.objectContaining({ id: owner.id }));
    expect((await b.DB.listTempReferences(DEV)).map((r) => r.case_c)).toEqual([18.5]);
    expect((await b.DB.listDeviceCalibration(DEV)).map((r) => [r.itc_counts_per_c, r.self_current_set])).toEqual([[77, 1]]);
    expect((await b.DB.listOcv(DEV)).map((o) => [o.soc_method, o.firmware])).toEqual([['bci-v1', '0.34.0']]);
    expect((await b.DB.listCranksForSyncSince(DEV, 0, 10)).map((c) => [c.captureRev, c.captureRevSource])).toEqual([[3, 'timeline']]);
    const est = await b.DB.listEstimatorState(DEV);
    expect(est.map((e) => [e.flags, e.anchor_byte, e.firmware])).toEqual([[0x11, 0x0f, '0.34.0']]);
    expect((await b.DB.batteryHistory(a.vid))[0]).toMatchObject({ rated_cca_source: 'label', rating_standard: 'SAE' });
  });

  test('the detectors run at the end of the pull, and their rows go up on the next push', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = await phone(cloud);
    // A rail row (+1,200 A at 11.5 V) in the board's log.
    await DB.insertSamples(DEV, [
      { epochS: T - 300, volts: 12.6, amps: -0.3, tempC: 20, soc: null },
      { epochS: T - 290, volts: 11.5, amps: 1200, tempC: 20, soc: null },
      { epochS: T - 280, volts: 12.6, amps: -0.3, tempC: 20, soc: null },
    ]);
    await sync.syncToCloud();
    const rail = (await DB.listAnnotations(DEV)).filter((x) => x.kind === 'RAIL' && x.source === 'detector');
    expect(rail.map((x) => x.from_s)).toEqual([T - 290]);
    await sync.syncToCloud();
    expect(cloud.rows('data_annotations').some((x) => x.id === rail[0].id && x.source === 'detector')).toBe(true);
  });
});

describe('a project WITH 20261021000000: corrections and volume (B1.3 review notes)', () => {
  test('a temp-reference correction on one phone reaches the other, and the other never re-sends its stale copy', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const a = await phone(cloud);               // 18.5 C at T - 50, stamped T
    await a.sync.syncToCloud();
    const b = load(cloud);
    await b.sync.syncToCloud();
    await b.sync.syncToCloud();
    expect((await b.DB.listTempReferences(DEV)).map((r) => r.case_c)).toEqual([18.5]);

    clock.mockReturnValue((T + 60) * 1000);
    await a.DB.insertTempReference({ device_id: DEV, epoch_s: T - 50, case_c: 19.5, method: 'probe', note: 'retaken' });
    await a.sync.syncToCloud();
    expect(cloud.rows('temp_references')).toEqual([expect.objectContaining({ case_c: 19.5, updated_at: T + 60 })]);

    const before = cloud.log('temp_references', 'upsert').length;
    await b.sync.syncToCloud();
    // B sent nothing (its copy came from the cloud), and took the correction.
    expect(cloud.log('temp_references', 'upsert').length).toBe(before);
    expect(cloud.rows('temp_references')).toEqual([expect.objectContaining({ case_c: 19.5 })]);
    expect((await b.DB.listTempReferences(DEV)).map((r) => [r.case_c, r.method])).toEqual([[19.5, 'probe']]);
  });

  test('more annotations than one page, all stamped in one second, all go up in one push', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = await phone(cloud);
    const n = sync.ANNOTATION_PUSH_PAGE + 7;
    await DB.inTransaction(async () => {
      for (let i = 0; i < n; i++) {
        await DB.upsertAnnotation({
          id: annotationId(DEV, 'TEMP_INVALID', 1_700_000_000 + i), device_id: DEV, kind: 'TEMP_INVALID',
          from_s: 1_700_000_000 + i, to_s: 1_700_000_000 + i, source: 'detector', detector: 'detectSpike', detector_version: 1,
          params: null, note: null, retracted_at: null, created_at: T, updated_at: T,
        });
      }
    });
    await sync.syncToCloud();
    expect(cloud.rows('data_annotations').filter((x) => x.kind === 'TEMP_INVALID' && x.source === 'detector')).toHaveLength(n);
  });
});

describe('a project WITHOUT 20261021000000', () => {
  test('today\'s column lists exactly, no request to either new table, and no failure', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    cloud.fail('data_annotations', 'select', MISSING, Infinity);
    const { sync, DB } = await phone(cloud);
    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();

    const NEW: Record<string, string[]> = {
      estimator_state: ['flags', 'anchor_byte', 'firmware'],
      device_calibration: ['itc_counts_per_c', 'shunt_verified', 'zero_forced', 'self_current_set'],
      ocv_readings: ['soc_method', 'firmware'],
      crank_events: ['capture_rev', 'capture_rev_source'],   // crank_events.flags is the old crank-flags column
      batteries: ['rated_cca_source', 'rating_standard'],
    };
    for (const [t, cols0] of Object.entries(NEW)) {
      const cols = columnsOf(cloud, t);
      expect(cols.length).toBeGreaterThan(3);
      expect([t, cols.filter((c) => cols0.includes(c))]).toEqual([t, []]);
    }
    expect(cloud.log('data_annotations').map((q) => q.op)).toEqual(['select']);   // the probe, and nothing else
    expect(cloud.log('temp_references')).toEqual([]);
    expect(await DB.syncWatermark(sync.ACCURACY_SCHEMA_SCOPE, '')).toBe(1);
    // The detectors still ran locally: the known faults are on the phone.
    expect((await DB.listAnnotations(DEV)).length).toBeGreaterThan(0);
  });

  test('no answer at all (offline probe) is treated the same, and is not itself a sync failure', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    cloud.fail('data_annotations', 'select', 'TypeError: Network request failed', 1);
    const { sync } = await phone(cloud);
    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();
    expect(columnsOf(cloud, 'estimator_state')).not.toContain('flags');
  });

  test('once the migration lands, the rows that went up without their columns are sent again with them', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    cloud.fail('data_annotations', 'select', MISSING, Infinity);
    const { sync, DB } = await phone(cloud);
    await sync.syncToCloud();
    expect('flags' in cloud.rows('estimator_state')[0]).toBe(false);
    expect('capture_rev' in cloud.rows('crank_events')[0]).toBe(false);

    cloud.clearInjections();                       // Chris ran `supabase db push`
    clock.mockReturnValue((T + 7200) * 1000);      // past every push overlap
    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();
    expect(await DB.syncWatermark(sync.ACCURACY_SCHEMA_SCOPE, '')).toBe(2);
    expect(cloud.rows('estimator_state')[0]).toMatchObject({ flags: 0x11, anchor_byte: 0x0f, firmware: '0.34.0' });
    expect(cloud.rows('crank_events')[0]).toMatchObject({ capture_rev: 3, capture_rev_source: 'timeline' });
    expect(cloud.rows('device_calibration')[0]).toMatchObject({ itc_counts_per_c: 77 });
    expect(cloud.rows('ocv_readings')[0]).toMatchObject({ soc_method: 'bci-v1' });
  });
});

describe('the probe', () => {
  test('a missing relation is "absent"; anything else unexplained is "unknown", never "present"', async () => {
    const cloud = new FakeSupabase({ userId: OWNER });
    const { sync } = load(cloud);
    expect(await sync.probeAccuracySchema(cloud)).toBe('present');
    cloud.fail('data_annotations', 'select', { message: "Could not find the table 'public.data_annotations' in the schema cache", code: 'PGRST205' });
    expect(await sync.probeAccuracySchema(cloud)).toBe('absent');
    cloud.fail('data_annotations', 'select', 'JWT expired');
    expect(await sync.probeAccuracySchema(cloud)).toBe('unknown');
    expect(sync.isMissingRelation({ message: 'x', code: '42P01' })).toBe(true);
    expect(sync.isMissingRelation({ message: 'permission denied for table data_annotations', code: '42501' })).toBe(false);
  });
});
