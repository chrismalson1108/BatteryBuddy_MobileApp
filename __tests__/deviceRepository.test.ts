/// <reference types="node" />
/**
 * The device-side repository, run for real: what the phone keeps about a
 * board between connections, and what the cloud is allowed to overwrite.
 *
 * ⚠️ APP-02. The 'up' link event now carries the reset reason and uptime the
 * board reported on reconnect - the evidence that separates "it keeps
 * disconnecting" from "it keeps rebooting" - and upsertDevice no longer drops
 * clock_epoch_s, clock_uptime_ms, free_heap and last_error_code on the floor
 * when the cloud pull hands them over, nor erases them when a later upsert
 * does not mention them.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

type Repo = typeof import('../src/db');

function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

const DEV = '441d644f733a';
const T = 1_790_000_000;

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

describe('APP-02: link events carry the boot evidence', () => {
  test('recordLinkEvent stores reset_reason and uptime_ms, and both reads return them', async () => {
    const DB = fresh();
    await DB.recordLinkEvent(DEV, 'down', 'ble-error 6: timeout', T - 30);
    await DB.recordLinkEvent(DEV, 'up', 'boot=TASK_WDT uptime=12.3s heap=90000', T, { resetReason: 6, uptimeMs: 12_300 });
    await DB.recordLinkEvent(DEV, 'up', null, T + 60);                       // no extra: columns NULL, not 0

    const listed = await DB.listLinkEvents(DEV, T - 3600, T + 3600);
    // Re-pinned for schema v18: every read now also returns the eight crash
    // report columns (firmware 0.29, DeviceInfo bytes 16-29). None of these
    // calls passes a report, so all eight are NULL - "not reported", never 0.
    const noCrash = { crash_flags: null, loop_phase: null, ble_phase: null, sampler_phase: null,
                      bulk_op: null, exc_pc: null, ds_since_connect: null, ds_since_bulk: null };
    expect(listed).toEqual([
      { epoch_s: T - 30, event: 'down', reason: 'ble-error 6: timeout', reset_reason: null, uptime_ms: null, ...noCrash },
      { epoch_s: T, event: 'up', reason: 'boot=TASK_WDT uptime=12.3s heap=90000', reset_reason: 6, uptime_ms: 12_300, ...noCrash },
      { epoch_s: T + 60, event: 'up', reason: null, reset_reason: null, uptime_ms: null, ...noCrash },
    ]);
    const forSync = await DB.linkEventsForSync(DEV);
    expect(forSync.map((r) => r.reset_reason)).toEqual([null, 6, null]);
    expect(forSync.map((r) => r.uptime_ms)).toEqual([null, 12_300, null]);
    expect(forSync[1].device_id).toBe(DEV);
  });

  test('a reconnect storm inside one second is still one row', async () => {
    const DB = fresh();
    await DB.recordLinkEvent(DEV, 'up', 'a', T, { resetReason: 1, uptimeMs: 5 });
    await DB.recordLinkEvent(DEV, 'up', 'b', T, { resetReason: 9, uptimeMs: 7 });
    const rows = await DB.listLinkEvents(DEV, T, T);
    expect(rows).toHaveLength(1);
    expect(rows[0].reset_reason).toBe(1);   // INSERT OR IGNORE: the first stands
  });
});

describe('APP-02: upsertDevice keeps the board\'s health columns', () => {
  test('persists clock, heap, last error and zeroed, and a later upsert without them keeps them', async () => {
    const DB = fresh();
    await DB.upsertDevice({
      device_id: DEV, transport: 'ble', firmware: '0.25.0',
      clock_epoch_s: T - 100, clock_uptime_ms: 5, free_heap: 1, last_error_code: 6, zeroed: 1,
    });
    let row = (await DB.listDevices()).find((d) => d.device_id === DEV)!;
    // Before the fix: all four health columns NULL - the INSERT never named them.
    expect(row.clock_epoch_s).toBe(T - 100);
    expect(row.clock_uptime_ms).toBe(5);
    expect(row.free_heap).toBe(1);
    expect(row.last_error_code).toBe(6);
    expect(row.zeroed).toBe(1);

    // The sync's "our copy is newer" branch: pairing facts only.
    await DB.upsertDevice({ device_id: DEV, vehicle_id: null, label: 'Ute board', transport: 'ble', last_seen_at: T });
    row = (await DB.listDevices()).find((d) => d.device_id === DEV)!;
    expect(row.label).toBe('Ute board');
    expect(row.firmware).toBe('0.25.0');
    expect(row.clock_uptime_ms).toBe(5);
    expect(row.free_heap).toBe(1);
    expect(row.last_error_code).toBe(6);
    expect(row.zeroed).toBe(1);
    expect(row.last_seen_at).toBe(T);

    // A newer observation does replace the old one.
    await DB.upsertDevice({ device_id: DEV, transport: 'ble', free_heap: 2, clock_uptime_ms: 9 });
    row = (await DB.listDevices()).find((d) => d.device_id === DEV)!;
    expect(row.free_heap).toBe(2);
    expect(row.clock_uptime_ms).toBe(9);
    expect(row.last_error_code).toBe(6);
  });

  test('last_seen_at defaults to now on insert, and vehicle_id null does not unpair', async () => {
    const DB = fresh();
    const v = await DB.createVehicle({ name: 'Ute' });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: v, transport: 'ble' });
    await DB.upsertDevice({ device_id: DEV, transport: 'sim' });
    const row = (await DB.listDevices())[0];
    expect(row.vehicle_id).toBe(v);
    expect(row.transport).toBe('sim');      // transport is always the latest, as before
    expect(row.last_seen_at).toBe(T);
  });
});

describe('APP-03: countRecentBoots', () => {
  test('counts recent "up" rows whose uptime says the board had just booted, newest reason first', async () => {
    const DB = fresh();
    const H = 3600;
    // Four boots in the last hour (uptime 5 s), one reconnect to a long-running
    // board (uptime 1 h), one boot an age ago, and a 'down' that must not count.
    await DB.recordLinkEvent(DEV, 'up', null, T - 50 * 60, { resetReason: 6, uptimeMs: 5000 });
    await DB.recordLinkEvent(DEV, 'up', null, T - 40 * 60, { resetReason: 6, uptimeMs: 5000 });
    await DB.recordLinkEvent(DEV, 'up', null, T - 30 * 60, { resetReason: 9, uptimeMs: 5000 });
    await DB.recordLinkEvent(DEV, 'up', null, T - 20 * 60, { resetReason: null, uptimeMs: 5000 });  // 0.25.0: no reason
    await DB.recordLinkEvent(DEV, 'up', null, T - 10 * 60, { resetReason: 1, uptimeMs: 3_600_000 });
    await DB.recordLinkEvent(DEV, 'down', null, T - 5 * 60, { resetReason: 4, uptimeMs: 10 });
    await DB.recordLinkEvent(DEV, 'up', null, T - 7 * H, { resetReason: 4, uptimeMs: 5000 });
    await DB.recordLinkEvent('441d645096ae', 'up', null, T - 60, { resetReason: 5, uptimeMs: 10 });

    const r = await DB.countRecentBoots(DEV, T - 6 * H);
    expect(r.n).toBe(4);
    // The newest recent BOOT - the 0.25.0 board that said nothing - not the
    // newest 'up' (uptime 1 h) and not the newest row that happens to carry a
    // reason. "Last reset cause unknown" is the honest answer there.
    expect(r.lastResetReason).toBeNull();

    expect(await DB.countRecentBoots(DEV, T - 35 * 60)).toEqual({ n: 2, lastResetReason: null });
    expect(await DB.countRecentBoots(DEV, T - 25 * 60)).toEqual({ n: 1, lastResetReason: null });
    expect(await DB.countRecentBoots(DEV, T)).toEqual({ n: 0, lastResetReason: null });
  });

  // ⚠️ "RESTARTED 3 TIMES" MUST BE A MEASURED COUNT. Every 'up' with uptime
  // under two minutes was counted, so one boot followed by three quick
  // reconnects - a flaky radio, not a flaky board - read as four restarts.
  // A boot is an INSTANT, epoch_s - uptime_ms/1000, and reconnects inside one
  // boot all imply the same one (to within the phone clock's whole seconds).
  test('three reconnects inside one boot are ONE boot', async () => {
    const DB = fresh();
    const boot = T - 300;
    await DB.recordLinkEvent(DEV, 'up', null, boot + 5, { resetReason: 6, uptimeMs: 5_400 });
    await DB.recordLinkEvent(DEV, 'up', null, boot + 41, { resetReason: 6, uptimeMs: 40_900 });
    await DB.recordLinkEvent(DEV, 'up', null, boot + 97, { resetReason: 6, uptimeMs: 96_200 });
    expect(await DB.countRecentBoots(DEV, T - 3600)).toEqual({ n: 1, lastResetReason: 6 });
  });

  test('two real boots are two, even with reconnects inside each', async () => {
    const DB = fresh();
    const b1 = T - 900, b2 = T - 300;
    await DB.recordLinkEvent(DEV, 'up', null, b1 + 6, { resetReason: 6, uptimeMs: 6_000 });
    await DB.recordLinkEvent(DEV, 'up', null, b1 + 70, { resetReason: 6, uptimeMs: 69_500 });
    await DB.recordLinkEvent(DEV, 'up', null, b2 + 4, { resetReason: 9, uptimeMs: 4_100 });
    await DB.recordLinkEvent(DEV, 'up', null, b2 + 30, { resetReason: 9, uptimeMs: 30_700 });
    expect(await DB.countRecentBoots(DEV, T - 3600)).toEqual({ n: 2, lastResetReason: 9 });
  });

  test('boots 12 s apart (faster than the post-sync reset loop can go) are NOT merged', async () => {
    const DB = fresh();
    for (let k = 0; k < 4; k++) {
      await DB.recordLinkEvent(DEV, 'up', null, T - 200 + 12 * k + 3, { resetReason: 6, uptimeMs: 3_000 });
    }
    expect((await DB.countRecentBoots(DEV, T - 3600)).n).toBe(4);
  });

  test('an "up" with no uptime recorded is not a boot', async () => {
    // Firmware before the STATUS read, or a readStatus that failed: unknown
    // uptime is not evidence of a restart.
    const DB = fresh();
    await DB.recordLinkEvent(DEV, 'up', null, T - 60);
    await DB.recordLinkEvent(DEV, 'up', null, T - 30, { resetReason: 6, uptimeMs: null });
    expect(await DB.countRecentBoots(DEV, T - 3600)).toEqual({ n: 0, lastResetReason: null });
  });
});

describe('listOpenAlertKinds', () => {
  test('is the set of kinds with an unresolved alert on this vehicle, acknowledged or not', async () => {
    const DB = fresh();
    const v = await DB.createVehicle({ name: 'Ute' });
    const w = await DB.createVehicle({ name: 'Van' });
    const base = { vehicle_id: v, device_id: DEV, severity: 'warn' as const, title: 't', body: null };
    const a = (await DB.raiseAlert({ ...base, kind: 'weak_start' }))!;
    await DB.raiseAlert({ ...base, kind: 'low_charge' });
    await DB.raiseAlert({ ...base, kind: 'parasitic' });
    await DB.raiseAlert({ ...base, vehicle_id: w, kind: 'alternator_fault' });
    await DB.acknowledgeAlert(a);                       // acknowledged: still open
    // parasitic resolved. These are stand-in kinds, not real AlertKinds, so the pass's evaluated set is named (E46:
    // resolveMissingAlerts closes only kinds the caller evaluates; by default the kinds domain/alerts knows).
    await DB.resolveMissingAlerts(v, ['weak_start', 'low_charge'], ['weak_start', 'low_charge', 'parasitic']);

    expect((await DB.listOpenAlertKinds(v)).sort()).toEqual(['low_charge', 'weak_start']);
    expect(await DB.listOpenAlertKinds(w)).toEqual(['alternator_fault']);
    expect(await DB.listOpenAlertKinds('nobody')).toEqual([]);
  });
});

describe('APP-11: recentCrankSeqs', () => {
  test('the newest n sequence numbers, highest first, for this device only', async () => {
    const DB = fresh();
    const ev = (seq: number) => ({
      seq, uptimeMs: seq, epochS: T + seq, vRest: 12.6, vMin: 9.8, iPeak: -300, durationMs: 800, rInt: 0.005,
      ccaEst: 500, tempC: 20, sampleCount: 10, flags: 0, bucketMs: 0.256, prePoints: 1, vMax: null, iMax: null,
      iAtVmin: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
    });
    await DB.insertCranks(DEV, null, [3, 1, 20, 7, 15].map(ev));
    await DB.insertCranks('441d645096ae', null, [99].map(ev));
    expect(await DB.recentCrankSeqs(DEV, 3)).toEqual([20, 15, 7]);
    expect(await DB.recentCrankSeqs(DEV, 12)).toEqual([20, 15, 7, 3, 1]);   // the board's ring is 12 deep
    expect(await DB.recentCrankSeqs('nobody', 12)).toEqual([]);
  });
});

describe('APP-06/07: incremental push and batched pull', () => {
  test('linkEventsForSync is since-bounded (exclusive) and oldest first, so a partial push still advances', async () => {
    const DB = fresh();
    for (let i = 0; i < 10; i++) await DB.recordLinkEvent(DEV, i % 2 ? 'up' : 'down', null, T + i * 60);
    const all = await DB.linkEventsForSync(DEV);
    expect(all.map((r) => r.epoch_s)).toEqual(Array.from({ length: 10 }, (_, i) => T + i * 60));   // before: DESC
    const since = await DB.linkEventsForSync(DEV, T + 4 * 60);
    expect(since.map((r) => r.epoch_s)[0]).toBe(T + 5 * 60);          // strictly after the mark
    expect(since).toHaveLength(5);
    const page = await DB.linkEventsForSync(DEV, 0, 3);
    expect(page.map((r) => r.epoch_s)).toEqual([T, T + 60, T + 120]);  // the OLDEST three, not the newest
  });

  test('insertCloudLocations writes a batch in one transaction and never overwrites a local point', async () => {
    const DB = fresh();
    await DB.recordLocation(DEV, { epochS: T, lat: 1, lng: 2, accuracyM: 5 });
    const n = await DB.insertCloudLocations([
      { device_id: DEV, epoch_s: T, lat: 9, lng: 9, accuracy_m: null, speed_mps: null, altitude_m: null },   // exists: ignored
      { device_id: DEV, epoch_s: T + 1, lat: 1.1, lng: 2.1, accuracy_m: 4, speed_mps: 3, altitude_m: 10 },
      { device_id: DEV, epoch_s: T + 2, lat: 1.2, lng: 2.2, accuracy_m: null, speed_mps: null, altitude_m: null },
    ]);
    expect(n).toBe(2);
    const pts = await DB.listLocations(DEV, T, T + 10);
    expect(pts.map((p) => [p.epoch_s, p.lat])).toEqual([[T, 1], [T + 1, 1.1], [T + 2, 1.2]]);
    expect(await DB.insertCloudLocations([])).toBe(0);
  });

  test('insertCloudEstimatorStates writes a batch, keeps the local row on conflict, and carries the v16 columns', async () => {
    const DB = fresh();
    const row = (read_at: number, reboots: number): import('../src/db').EstimatorStateRow => ({
      device_id: DEV, read_at, anchored: 1, trip_chg_as: 1, trip_dsg_as: -1, gains_chg: '[1,1,1,1]', gains_dsg: '[1,1,1,1]',
      last_ocv_volts: 12.6, last_ocv_temp_c: 20, last_ocv_epoch: T, last_ocv_rested_s: 4000, state_saved_at: T,
      reboots, rated_cca: 625, ocv_method: 1, ocv_v0: 12.2, ocv_v1: 12.25, ocv_v2: 12.27, ocv_extrapolated: 12.3,
      park_as: 0, park_seconds: 0, park_rest_as: -3, park_rest_seconds: 1800, park_open: 1,
      capacity_ah: 50, park_rest_net: 1, min_free_heap: 80_000, flags: 3,
    });
    // A local reading at T already exists with reboots 7; the cloud copy says 99.
    await (await DB.db()).runAsync(
      'INSERT INTO estimator_state (device_id, read_at, anchored, reboots) VALUES (?,?,?,?)', [DEV, T, 1, 7]);
    const n = await DB.insertCloudEstimatorStates([row(T, 99), row(T + 1, 8), row(T + 2, 8)]);
    expect(n).toBe(2);
    const all = await DB.listEstimatorState(DEV);
    expect(all.map((r) => [r.read_at, r.reboots])).toEqual([[T, 7], [T + 1, 8], [T + 2, 8]]);
    expect(all[1].capacity_ah).toBe(50);
    expect(all[1].park_rest_net).toBe(1);
    expect(all[1].min_free_heap).toBe(80_000);
    // Local only until 20261021000000; the accuracy batch (B1.3) mirrors RawState
    // byte 2, so a restored row now keeps the flags another phone read.
    expect(all[1].flags).toBe(3);
    // A pre-0.28 cloud row has none of those keys: NULL, not 0.
    const { capacity_ah, park_rest_net, min_free_heap, flags, ...legacy } = row(T + 3, 8);
    await DB.insertCloudEstimatorStates([legacy as any]);
    const last = (await DB.listEstimatorState(DEV)).at(-1)!;
    expect([last.capacity_ah, last.park_rest_net, last.min_free_heap]).toEqual([null, null, null]);
    expect([last.flags, last.anchor_byte, last.firmware]).toEqual([null, null, null]);
    expect(await DB.insertCloudEstimatorStates([])).toBe(0);
  });
});

describe('X-01: an OCV row says which curve produced its soc', () => {
  test('recordOcv stores soc_method when given, NULL when not, and listOcv returns it', async () => {
    const DB = fresh();
    expect(await DB.recordOcv(DEV, { epochS: T - 7200, volts: 12.50, tempC: 20, soc: 0.78, restedS: 4000 }, 0)).toBe(true);
    expect(await DB.recordOcv(DEV, { epochS: T, volts: 12.52, tempC: 21, soc: 0.81, restedS: 4000, socMethod: 'bci-v1' }, 0)).toBe(true);
    const rows = await DB.listOcv(DEV);
    expect(rows.map((r) => [r.epoch_s, r.soc_method])).toEqual([[T, 'bci-v1'], [T - 7200, null]]);
    // Rate-limiting is unchanged by the extra field.
    expect(await DB.recordOcv(DEV, { epochS: T + 60, volts: 12.52, tempC: 21, soc: 0.81, restedS: 4000, socMethod: 'bci-v1' })).toBe(false);
  });
});

describe('X-03 / X-09 / X-04 / FW-03: recordEstimatorState keeps the 0.28 fields', () => {
  // ⚠️ DELIBERATELY LEGACY-SHAPED: the 0.28 fields (flags, estimatorsRan, parkRestIsNet, carState,
  // capacityAh, minFreeHeap) are ABSENT, not null - that is the case recordEstimatorState must store as
  // NULL rather than 0. The cast says so to the type checker; the values and assertions are unchanged.
  const raw = (): import('../src/device/contract').RawEstimatorState => ({
    version: 1, anchored: true, tripChgAs: 10, tripDsgAs: -20, gainsChg: [1, 1, 1, 1], gainsDsg: [1, 1, 1, 1],
    lastOcvVolts: 12.6, lastOcvTempC: 20, lastOcvEpoch: T - 100, lastOcvRestedS: 4000, stateSavedAt: T - 50,
    reboots: 7, ratedCca: 625, ocvMethod: 1 as any, ocvV0: 12.2, ocvV1: 12.25, ocvV2: 12.27, ocvExtrapolated: 12.3,
    resting: true, restedS: 500, parkAs: -3, parkSeconds: 1800, parkRestAs: -2, parkRestSeconds: 1700, parkOpen: true,
  } as unknown as import('../src/device/contract').RawEstimatorState);

  test('a 0.28 frame stores capacity_ah, park_rest_net, flags and min_free_heap', async () => {
    const DB = fresh();
    await DB.recordEstimatorState(DEV, {
      ...raw(), capacityAh: 50, parkRestIsNet: true, flags: 0x03, minFreeHeap: 81_000, estimatorsRan: true,
    } as any, T);
    const r = (await DB.latestEstimatorState(DEV))!;
    expect(r.capacity_ah).toBe(50);          // before the fix: null - the INSERT never named it
    expect(r.park_rest_net).toBe(1);
    expect(r.flags).toBe(3);
    expect(r.min_free_heap).toBe(81_000);
    expect(r.reboots).toBe(7);
    expect(r.park_open).toBe(1);
  });

  test('a 0.22-0.27 frame (fields absent or null) stores NULL, never 0', async () => {
    const DB = fresh();
    await DB.recordEstimatorState(DEV, raw(), T);
    await DB.recordEstimatorState(DEV, { ...raw(), capacityAh: null, parkRestIsNet: null, flags: 0, minFreeHeap: null } as any, T + 1);
    const rows = await DB.listEstimatorState(DEV);
    expect(rows.map((r) => [r.capacity_ah, r.park_rest_net, r.min_free_heap])).toEqual([[null, null, null], [null, null, null]]);
    // flags is the raw byte: 0 is a real value (an older board's byte 2) and is kept as 0.
    expect(rows.map((r) => r.flags)).toEqual([null, 0]);
  });
});

describe('FW-08: device_calibration is a per-read snapshot of the Config frame', () => {
  // ⚠️ DELIBERATELY PRE-0.28-SHAPED: the frame-integrity counters are ABSENT (see raw() above).
  const cfg = (): import('../src/device/contract').DeviceConfig => ({
    chemistry: 0, ratedCca: 625, ratedAh: 50, reserveCapacityMin: 90, installedAt: T - 86400,
    shuntMicroOhm: 100, vGainPpm: 1200, vOffsetUv: -300, calibratedAt: T - 3600, voltsCalibrated: true,
    zeroed: true, calibrationComplete: true, zeroTempC: 23.5,
  } as unknown as import('../src/device/contract').DeviceConfig);

  test('a 0.28 Config stores every register and the frame-integrity counters', async () => {
    const DB = fresh();
    await DB.recordDeviceCalibration(DEV, {
      ...cfg(), adcFlagsPresent: true, crcProven: true, crcEnforced: false, reinits: 2, crcBad: 5, zeroCounts: -726,
    } as any, T);
    const r = (await DB.latestDeviceCalibration(DEV))!;
    expect(r).toEqual({
      device_id: DEV, read_at: T, calibrated_at: T - 3600, volts_calibrated: 1, zeroed: 1, zero_temp_c: 23.5,
      shunt_micro_ohm: 100, v_gain_ppm: 1200, v_offset_uv: -300,
      zero_counts: -726, crc_proven: 1, crc_enforced: 0, crc_bad: 5, reinits: 2,
      // v22: a 0.28 board does not report the 0.34.0 fields - NULL, never 0 or false.
      itc_counts_per_c: null, shunt_verified: null, zero_forced: null, self_current_set: null,
      // v25 (OPEN_WORK E45 F2): no Status trim passed - NULL, "not reported", never 0.
      temp_trim_c: null,
    });
  });

  test('a pre-0.28 Config stores NULL for the counters, and a null zero temperature stays NULL', async () => {
    const DB = fresh();
    await DB.recordDeviceCalibration(DEV, { ...cfg(), zeroTempC: null, calibratedAt: 0, zeroed: false }, T);
    const r = (await DB.latestDeviceCalibration(DEV))!;
    expect([r.zero_counts, r.crc_proven, r.crc_enforced, r.crc_bad, r.reinits]).toEqual([null, null, null, null, null]);
    expect(r.zero_temp_c).toBeNull();
    expect(r.calibrated_at).toBe(0);     // 0 = never, as the wire says; not null
    expect(r.zeroed).toBe(0);
  });

  test('one row per read; a re-read in the same second replaces, and the newest is returned', async () => {
    const DB = fresh();
    await DB.recordDeviceCalibration(DEV, cfg(), T);
    await DB.recordDeviceCalibration(DEV, { ...cfg(), zeroed: false }, T);
    await DB.recordDeviceCalibration(DEV, { ...cfg(), vGainPpm: 1300 }, T + 10);
    await DB.recordDeviceCalibration('441d645096ae', cfg(), T + 20);
    const d = await DB.db();
    expect((await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM device_calibration WHERE device_id = ?', [DEV]))!.n).toBe(2);
    expect((await DB.latestDeviceCalibration(DEV))!.v_gain_ppm).toBe(1300);
    expect(await DB.latestDeviceCalibration('nobody')).toBeNull();
  });
});

describe('X-04: a RawState frame the app could not decode is remembered, not swallowed', () => {
  test('setLastRawStateError writes the message, clears with null, and the row reads it back', async () => {
    const DB = fresh();
    await DB.upsertDevice({ device_id: DEV, transport: 'ble' });
    await DB.setLastRawStateError(DEV, 'RawState: 128 bytes, expected 124 or one of 80/96/104');
    let row = (await DB.listDevices())[0];
    expect(row.last_raw_state_error).toBe('RawState: 128 bytes, expected 124 or one of 80/96/104');
    // An upsert that says nothing about it leaves it alone - it is not an
    // upsertDevice field at all.
    await DB.upsertDevice({ device_id: DEV, transport: 'ble', firmware: '0.29.0' });
    row = (await DB.listDevices())[0];
    expect(row.last_raw_state_error).toMatch(/128 bytes/);
    await DB.setLastRawStateError(DEV, null);
    row = (await DB.listDevices())[0];
    expect(row.last_raw_state_error).toBeNull();
  });
});

describe('isKnownInstallDate - the connect-time write-back\'s "has this phone seen the board\'s battery"', () => {
  test('true for this vehicle\'s current or RETIRED battery, or one this monitor was on; false otherwise', async () => {
    const DB = fresh();
    const v = await DB.createVehicle({ name: 'Ute' });
    const w = await DB.createVehicle({ name: 'Van' });
    const x = await DB.createVehicle({ name: 'Old car' });
    await DB.createBattery({ vehicle_id: v, chemistry: 0, rated_cca: 625, installed_at: T - 400 * 86400 });
    await DB.replaceBattery(v, { chemistry: 0, rated_cca: 700, installed_at: T - 10 * 86400 });   // the first one retired
    await DB.createBattery({ vehicle_id: w, chemistry: 0, rated_cca: 500, installed_at: T - 99 });
    await DB.createBattery({ vehicle_id: x, device_id: DEV, chemistry: 0, rated_cca: 550, installed_at: T - 77 });
    expect(await DB.isKnownInstallDate(T - 400 * 86400, v, DEV)).toBe(true);   // retired, still known
    expect(await DB.isKnownInstallDate(T - 10 * 86400, v, DEV)).toBe(true);    // current
    expect(await DB.isKnownInstallDate(T - 77, v, DEV)).toBe(true);            // the monitor's previous vehicle
    expect(await DB.isKnownInstallDate(T - 99, v, DEV)).toBe(false);           // an unrelated vehicle's same date
    expect(await DB.isKnownInstallDate(T - 98, v, DEV)).toBe(false);           // exact match only
    expect(await DB.isKnownInstallDate(T + 86400, v, DEV)).toBe(false);        // a battery this phone never saw
  });
});
