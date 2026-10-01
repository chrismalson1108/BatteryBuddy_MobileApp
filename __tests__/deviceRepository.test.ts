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
