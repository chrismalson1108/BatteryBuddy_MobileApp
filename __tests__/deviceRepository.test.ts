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
    expect(listed).toEqual([
      { epoch_s: T - 30, event: 'down', reason: 'ble-error 6: timeout', reset_reason: null, uptime_ms: null },
      { epoch_s: T, event: 'up', reason: 'boot=TASK_WDT uptime=12.3s heap=90000', reset_reason: 6, uptime_ms: 12_300 },
      { epoch_s: T + 60, event: 'up', reason: null, reset_reason: null, uptime_ms: null },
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
    await DB.resolveMissingAlerts(v, ['weak_start', 'low_charge']);  // parasitic resolved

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
