/// <reference types="node" />
/**
 * Settings -> Problems & events (JS build 40): the app's own failure log, the
 * timeline it shares with link_events, and the guarantees that make it safe
 * to call from a catch block.
 *
 * ⚠️ WHAT FAILS IF THESE GO. The log is called from the BLE telemetry
 * callback and the global JS error handler. A logEvent that throws turns a
 * handled failure into a crash; one that writes every call fills the table at
 * 2 Hz; a timeline that shows one restart per 'up' row says "restarted 4
 * times" about one boot and three reconnects.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { buildTimeline, countNew, filterTimeline, isRoutineAttempt, missedRestarts, timelineText, visibleEntries, type LinkRowWithDevice } from '../src/domain/problems';
import { lastResetFromColumns } from '../src/domain/crashReport';
import type { AppEventRow } from '../src/db';
import { CrashFlag } from '../src/device/contract';

type Repo = typeof import('../src/db');
type Log = typeof import('../src/lib/eventLog');

function fresh(): { DB: Repo; L: Log } {
  let DB!: Repo; let L!: Log;
  jest.isolateModules(() => {
    DB = require('../src/db');
    L = require('../src/lib/eventLog');
  });
  return { DB, L };
}

const DEV = '441d644f733a';
const T = 1_790_000_000;

const noCrash = {
  reset_reason: null, uptime_ms: null, crash_flags: null, loop_phase: null, ble_phase: null,
  sampler_phase: null, bulk_op: null, exc_pc: null, ds_since_connect: null, ds_since_bulk: null,
};

function up(epoch: number, uptimeMs: number | null, extra: Partial<LinkRowWithDevice> = {}): LinkRowWithDevice {
  return { device_id: DEV, epoch_s: epoch, event: 'up', reason: null, ...noCrash, uptime_ms: uptimeMs, ...extra } as LinkRowWithDevice;
}
function down(epoch: number, reason: string | null = null): LinkRowWithDevice {
  return { device_id: DEV, epoch_s: epoch, event: 'down', reason, ...noCrash } as LinkRowWithDevice;
}
function appRow(over: Partial<AppEventRow>): AppEventRow {
  return {
    id: 'a1', epoch_ms: T * 1000, category: 'sync', severity: 'error', code: 'sync.failed',
    message: 'Sync failed', detail: null, device_id: DEV, js_build: 40, firmware: '0.29.1', ...over,
  };
}

/* --------------------------------- eventLog -------------------------------- */

describe('eventLog: safe to call from anywhere', () => {
  test('a repeating code becomes one row a minute, and the next row counts the repeats', () => {
    const { L } = fresh();
    const base = { category: 'connection' as const, severity: 'warning' as const, code: 'telemetry.decode_failed', message: 'x', deviceId: DEV };
    expect(L.prepareEvent(base, 0)).not.toBeNull();
    expect(L.prepareEvent(base, 1_000)).toBeNull();
    expect(L.prepareEvent(base, 2_000)).toBeNull();
    expect(L.prepareEvent(base, 59_999)).toBeNull();
    const next = L.prepareEvent(base, 60_000)!;
    expect(next).not.toBeNull();
    expect(next.detail).toMatch(/^Repeated 3 more times/);
  });

  test('a self-retrying failure can widen its window (cloud pushes retry every 60 s)', () => {
    const { L } = fresh();
    const base = { category: 'cloud' as const, severity: 'error' as const, code: 'cloud.push_partial', message: 'x', windowMs: 15 * 60_000 };
    expect(L.prepareEvent(base, 0)).not.toBeNull();
    expect(L.prepareEvent(base, 60_000)).toBeNull();
    expect(L.prepareEvent(base, 14 * 60_000)).toBeNull();
    expect(L.prepareEvent(base, 15 * 60_000)!.detail).toMatch(/^Repeated 2 more times/);
  });

  test('the limiter is per code AND per board, so one board cannot hide another', () => {
    const { L } = fresh();
    const base = { category: 'sync' as const, severity: 'error' as const, code: 'sync.failed', message: 'x' };
    expect(L.prepareEvent({ ...base, deviceId: 'aaaaaaaaaaaa' }, 0)).not.toBeNull();
    expect(L.prepareEvent({ ...base, deviceId: 'bbbbbbbbbbbb' }, 1)).not.toBeNull();
    expect(L.prepareEvent({ ...base, code: 'cloud.push_failed', deviceId: 'aaaaaaaaaaaa' }, 2)).not.toBeNull();
  });

  test('a fatal event is never rate-limited: the last thing before a crash must not be swallowed', () => {
    const { L } = fresh();
    const base = { category: 'app' as const, severity: 'error' as const, code: 'js.exception', message: 'boom' };
    expect(L.prepareEvent(base, 0)).not.toBeNull();
    expect(L.prepareEvent({ ...base, fatal: true }, 10)).not.toBeNull();
  });

  test('stamps js_build and the connected board\'s firmware; truncates message and detail', () => {
    const { L } = fresh();
    L.setEventContext({ deviceId: DEV, firmware: '0.29.1' });
    const r = L.prepareEvent({ category: 'app', severity: 'error', code: 'c', message: 'm'.repeat(900), detail: 'd'.repeat(9000) }, 0)!;
    const { JS_BUILD } = require('../src/version');
    expect(r.js_build).toBe(JS_BUILD);
    expect(r.firmware).toBe('0.29.1');
    expect(r.device_id).toBe(DEV);
    expect(r.message.length).toBe(L.MAX_MESSAGE);
    expect(r.detail!.length).toBe(L.MAX_DETAIL);
  });

  test('logEvent never throws, even when the row cannot be built', () => {
    const { L } = fresh();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => L.logEvent(undefined as any)).not.toThrow();
    expect(() => L.logError(new Error('x'), { category: 'app', severity: 'error', code: 'c' })).not.toThrow();
    warn.mockRestore();
  });

  test('describeError handles an Error, a string and a plain object', () => {
    const { L } = fresh();
    expect(L.describeError(new Error('boom')).message).toBe('boom');
    expect(L.describeError('text').message).toBe('text');
    expect(L.describeError({ a: 1 }).message).toBe('{"a":1}');
  });

  test('logEvent writes the row to app_events (through the real repository)', async () => {
    const { DB, L } = fresh();
    L.logEvent({ category: 'cloud', severity: 'error', code: 'cloud.push_failed', message: 'Cloud upload failed', detail: 'link events: 400' });
    // logEvent is fire and forget; let the async insert settle.
    for (let i = 0; i < 5 && (await DB.listAppEvents()).length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const rows = await DB.listAppEvents();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: 'cloud', severity: 'error', code: 'cloud.push_failed', detail: 'link events: 400' });
  });
});

/* ------------------------------- repository -------------------------------- */

describe('app_events repository', () => {
  test('list is newest first; the sync read is oldest first past the watermark', async () => {
    const { DB } = fresh();
    await DB.insertAppEvent(appRow({ id: 'x1', epoch_ms: 1000 }));
    await DB.insertAppEvent(appRow({ id: 'x2', epoch_ms: 3000 }));
    await DB.insertAppEvent(appRow({ id: 'x3', epoch_ms: 2000 }));
    expect((await DB.listAppEvents()).map((r) => r.id)).toEqual(['x2', 'x3', 'x1']);
    expect((await DB.appEventsForSync(1000)).map((r) => r.id)).toEqual(['x3', 'x2']);
  });

  test('prune drops rows past 90 days and beyond the row cap', async () => {
    const { DB } = fresh();
    const now = 200 * 86_400_000;
    await DB.insertAppEvent(appRow({ id: 'old', epoch_ms: now - 91 * 86_400_000 }));
    await DB.insertAppEvent(appRow({ id: 'new', epoch_ms: now - 1 }));
    expect(await DB.pruneAppEvents(now)).toBe(1);
    expect((await DB.listAppEvents()).map((r) => r.id)).toEqual(['new']);
  });

  test('listAllLinkEvents returns every device\'s rows with the device id, newest first', async () => {
    const { DB } = fresh();
    await DB.recordLinkEvent(DEV, 'down', 'gone', T);
    await DB.recordLinkEvent('bbbbbbbbbbbb', 'up', null, T + 5, { resetReason: 6, uptimeMs: 9000 });
    const rows = await DB.listAllLinkEvents(T - 10);
    expect(rows.map((r) => [r.device_id, r.event])).toEqual([['bbbbbbbbbbbb', 'up'], [DEV, 'down']]);
  });
});

/* --------------------------------- timeline -------------------------------- */

describe('timeline', () => {
  test('a boot reconnected three times is ONE restart, not four', () => {
    const rows = [
      down(T - 20, 'ble-error: link lost'),
      up(T, 12_000, { reset_reason: 6 }),
      down(T + 20),
      up(T + 40, 52_000, { reset_reason: 6 }),     // same boot: T - 12 vs T + 40 - 52 = T - 12
      up(T + 90, 102_000, { reset_reason: 6 }),    // same boot again
    ];
    const t = buildTimeline([], rows);
    expect(t.filter((e) => e.category === 'board')).toHaveLength(1);
    // The two non-boot 'down's stay; the boot's 'up' rows are said by the restart.
    expect(t.filter((e) => e.category === 'connection').map((e) => e.title))
      .toEqual(['Lost the connection to the board', 'Lost the connection to the board']);
  });

  test('two boots minutes apart are two restarts', () => {
    const t = buildTimeline([], [up(T, 5_000, { reset_reason: 6 }), up(T + 600, 5_000, { reset_reason: 6 })]);
    expect(t.filter((e) => e.category === 'board')).toHaveLength(2);
  });

  test('an up after a long uptime is a radio reconnect, not a restart', () => {
    const t = buildTimeline([], [up(T, 3_600_000)]);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ category: 'connection', severity: 'info', title: 'Reconnected to the board' });
  });

  test('a 0.29 crash report is described with the crash card\'s own words', () => {
    const flags = CrashFlag.PRESENT | CrashFlag.CRUMBS_VALID | CrashFlag.STARVED_LOOP | CrashFlag.WAS_CONNECTED;
    const t = buildTimeline([], [up(T, 13_000, {
      reset_reason: 6, crash_flags: flags, loop_phase: 12, ble_phase: 0, sampler_phase: 0, bulk_op: 3,
      exc_pc: null, ds_since_connect: 110, ds_since_bulk: 108,
    })]);
    expect(t).toHaveLength(1);
    expect(t[0].severity).toBe('error');
    expect(t[0].title).toMatch(/^Board restarted: /);
    const text = t[0].detail.join(' ');
    expect(text).toMatch(/starved/);
    expect(text).toMatch(/10\.8 s after the last sync request/);
  });

  test('lastResetFromColumns is null when the board sent no report, and round-trips the flags', () => {
    expect(lastResetFromColumns({ crash_flags: null })).toBeNull();
    expect(lastResetFromColumns({ crash_flags: 0 })).toBeNull();
    const r = lastResetFromColumns({ crash_flags: CrashFlag.PRESENT | CrashFlag.STARVED_IDLE0, ds_since_bulk: 25 })!;
    expect(r.starvedIdle0).toBe(true);
    expect(r.starvedLoop).toBe(false);
    expect(r.sinceBulkS).toBe(2.5);
  });

  test('app events and link rows merge newest first, and filter by category', () => {
    const t = buildTimeline(
      [appRow({ id: 'e1', epoch_ms: (T + 30) * 1000, message: 'Sync failed' }),
       appRow({ id: 'e2', epoch_ms: (T + 50) * 1000, category: 'cloud', message: 'Cloud upload failed' })],
      [down(T + 40)],
    );
    expect(t.map((e) => e.title)).toEqual(['Cloud upload failed', 'Lost the connection to the board', 'Sync failed']);
    expect(filterTimeline(t, 'cloud').map((e) => e.title)).toEqual(['Cloud upload failed']);
    expect(filterTimeline(t, 'all')).toHaveLength(3);
  });

  test('countNew counts only problems after the last visit, not routine reconnects', () => {
    const t = buildTimeline([appRow({ id: 'e1', epoch_ms: (T + 30) * 1000 })], [up(T + 40, 3_600_000), down(T + 10)]);
    expect(countNew(t, T * 1000)).toBe(2);              // the sync error and the drop; not the reconnect
    expect(countNew(t, (T + 35) * 1000)).toBe(0);
  });

  test('share text names the category, severity, board and detail of each entry', () => {
    const t = buildTimeline([appRow({ id: 'e1', detail: 'link events: 400' })], [], new Map([[DEV, 'Millennium Falcon']]));
    const s = timelineText(t, () => 'TIME');
    expect(s).toContain('TIME  [Sync · error]  Sync failed');
    expect(s).toContain('board: Millennium Falcon');
    expect(s).toContain('link events: 400');
    expect(s).toContain('app build 40');
  });
});

/* ------------------------------ crash capture ------------------------------ */

describe('crash capture', () => {
  test('records an uncaught exception, then hands it to the original handler unchanged', async () => {
    const g = globalThis as any;
    const saved = g.ErrorUtils;
    const previous = jest.fn();
    let installedHandler: ((e: unknown, fatal?: boolean) => void) | null = null;
    g.ErrorUtils = { getGlobalHandler: () => previous, setGlobalHandler: (h: any) => { installedHandler = h; } };
    try {
      let C!: typeof import('../src/lib/crashCapture');
      let DB!: Repo;
      jest.isolateModules(() => { DB = require('../src/db'); C = require('../src/lib/crashCapture'); });
      await DB.db();                                       // open, so a fatal write can be synchronous
      C.installCrashCapture();
      C.installCrashCapture();                             // idempotent: still one wrapper
      expect(installedHandler).not.toBeNull();
      const err = new Error('render exploded');
      installedHandler!(err, true);
      expect(previous).toHaveBeenCalledWith(err, true);    // the app still crashes exactly as before
      for (let i = 0; i < 5 && (await DB.listAppEvents()).length === 0; i++) await new Promise((r) => setTimeout(r, 5));
      const rows = await DB.listAppEvents();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ category: 'app', severity: 'error', code: 'js.fatal', message: 'The app crashed' });
      expect(rows[0].detail).toContain('render exploded');
    } finally {
      g.ErrorUtils = saved;
    }
  });
});

/* ------------------------------ build 41 fixes ------------------------------ */

describe('build 41: restarts the page used to miss', () => {
  // The real row from 2026-10-01 20:08:12 CDT, Lukesmobile: the board came back
  // 383 s before the phone reconnected and reported the PANIC it died of.
  const field = up(T, 383_291, {
    reset_reason: 4, crash_flags: 135, loop_phase: 4, ble_phase: 0, sampler_phase: 7, bulk_op: 1,
    exc_pc: 1074812170, ds_since_connect: 1568, ds_since_bulk: 65534,
    reason: 'boot=PANIC uptime=383.3s heap=63100 crash=PANIC in=BleBulk/None/SaveCrank',
  });

  test('a crash report on a long-uptime reconnect is a restart, not "Reconnected"', () => {
    const t = buildTimeline([], [field]);
    expect(t).toHaveLength(1);
    expect(t[0].category).toBe('board');
    expect(t[0].severity).toBe('error');
    expect(t[0].title).toMatch(/^Board restarted: /);
    // Dated at the boot, not at the reconnect.
    expect(t[0].atMs).toBe(Math.round((T - 383.291) * 1000));
    expect(t[0].detail.join(' ')).toMatch(/SaveCrank|Save|crank/i);
  });

  test('...and the same boot reported again on later reconnects is still one restart', () => {
    const t = buildTimeline([], [field, up(T + 120, 503_291, { ...field, uptime_ms: 503_291 })]);
    expect(t.filter((e) => e.category === 'board')).toHaveLength(1);
  });

  test('a long-uptime reconnect with NO crash report is still just a reconnect', () => {
    const t = buildTimeline([], [up(T, 383_291)]);
    expect(t[0].title).toBe('Reconnected to the board');
  });

  test('missed restarts: 424 -> 437 with none seen is 13 the phone never saw (the drive)', () => {
    const m = missedRestarts([
      { device_id: DEV, read_at: T, reboots: 424 },
      { device_id: DEV, read_at: T + 4800, reboots: 437 },
    ], []);
    expect(m).toHaveLength(1);
    expect(m[0].title).toBe('Board restarted 13 times while no phone was connected');
    expect(m[0].severity).toBe('warning');
    expect(m[0].detail[0]).toMatch(/from 424 to 437/);
  });

  test('missed restarts subtract the boots the phone did see', () => {
    const seenBoot = up(T + 100, 5_000, { reset_reason: 4 });     // a boot inside the window
    const m = missedRestarts([
      { device_id: DEV, read_at: T, reboots: 437 },
      { device_id: DEV, read_at: T + 200, reboots: 438 },
    ], [seenBoot]);
    expect(m).toHaveLength(0);                                   // the one rise was seen
  });

  test('a counter that goes down (NVS erased) says nothing', () => {
    expect(missedRestarts([
      { device_id: DEV, read_at: T, reboots: 440 },
      { device_id: DEV, read_at: T + 60, reboots: 2 },
    ], [])).toHaveLength(0);
  });

  test('buildTimeline includes the missed-restart entry', () => {
    const t = buildTimeline([], [], new Map(), new Map(), [
      { device_id: DEV, read_at: T, reboots: 1 },
      { device_id: DEV, read_at: T + 60, reboots: 3 },
    ]);
    expect(t.map((e) => e.title)).toContain('Board restarted 2 times while no phone was connected');
  });

  test('the problem log stamps a firmware only on rows about the connected board', () => {
    const { L } = fresh();
    L.setEventContext({ deviceId: DEV, firmware: '0.29.1' });
    expect(L.prepareEvent({ category: 'connection', severity: 'warning', code: 'connect.failed', message: 'x', deviceId: '441d645096ae' }, 0)!.firmware).toBeNull();
    expect(L.prepareEvent({ category: 'sync', severity: 'error', code: 'sync.failed', message: 'x', deviceId: DEV }, 0)!.firmware).toBe('0.29.1');
    expect(L.prepareEvent({ category: 'app', severity: 'error', code: 'js.exception', message: 'x' }, 0)!.firmware).toBe('0.29.1');
  });
});

describe('build 41: history pulled from the cloud and the storage columns', () => {
  test('pulled link events and app events land once, and a second pull adds nothing', async () => {
    const { DB } = fresh();
    const link = { device_id: DEV, epoch_s: T, event: 'up' as const, reason: 'boot=PANIC', reset_reason: 4,
      uptime_ms: 1501, crash_flags: 135, loop_phase: 4, ble_phase: 0, sampler_phase: 7, bulk_op: 1,
      exc_pc: 1074812170, ds_since_connect: 74, ds_since_bulk: 51 };
    expect(await DB.insertPulledLinkEvents([link])).toBe(1);
    expect(await DB.insertPulledLinkEvents([link])).toBe(0);
    const rows = await DB.listAllLinkEvents(T - 10);
    expect(rows[0]).toMatchObject({ crash_flags: 135, exc_pc: 1074812170, sampler_phase: 7 });
    const ev = appRow({ id: 'remote-1' });
    expect(await DB.insertPulledAppEvents([ev])).toBe(1);
    expect(await DB.insertPulledAppEvents([ev])).toBe(0);
  });

  test('recordEstimatorState stores the storage health; rebootReadings reads the counter back', async () => {
    const { DB } = fresh();
    const { decodeRawState } = require('../src/device/codec');
    const FW = require('./fixtures/firmware_vectors.json');
    const hex: string = FW.vectors.rawStateStoreHealth.hex;
    const bytes = new Uint8Array(hex.match(/../g)!.map((h: string) => parseInt(h, 16)));
    await DB.recordEstimatorState(DEV, decodeRawState(bytes), T);
    const d = await DB.db();
    const r = await d.getFirstAsync<any>('SELECT fs_free_blocks,fs_free_min_blocks,waves_stored,last_save_result,saves_refused FROM estimator_state');
    expect(r).toEqual({ fs_free_blocks: 61, fs_free_min_blocks: 52, waves_stored: 12, last_save_result: 2, saves_refused: 3 });
    expect(await DB.rebootReadings(T - 1)).toEqual([{ device_id: DEV, read_at: T, reboots: 440 }]);
  });
});

/* -------------------- routine connection attempts (build 44) ------------------- */

describe('automatic attempts to reach a board that was not nearby are hidden by default', () => {
  // The two messages that made up all 28 connection failures on 2026-10-02.
  const away = appRow({ id: 'c1', category: 'connection', severity: 'warning', code: 'connect.failed',
    message: 'Could not connect to the board: Operation timed out' });
  const early = appRow({ id: 'c2', category: 'connection', severity: 'warning', code: 'connect.failed',
    message: 'Could not connect to the board: BluetoothLE is in unknown state', epoch_ms: T * 1000 + 1 });
  // A board that DID answer and then failed partway: not routine.
  const partway = appRow({ id: 'c3', category: 'connection', severity: 'warning', code: 'connect.failed',
    message: 'Could not connect to the board: app-timeout: discover services', epoch_ms: T * 1000 + 2 });
  const real = appRow({ id: 's1', epoch_ms: T * 1000 + 3 });

  test('classification', () => {
    expect(isRoutineAttempt('connect.failed', away.message)).toBe(true);
    expect(isRoutineAttempt('connect.failed', early.message)).toBe(true);
    expect(isRoutineAttempt('connect.failed', partway.message)).toBe(false);
    expect(isRoutineAttempt('sync.failed', 'Downloading history timed out')).toBe(false);
  });

  test('hidden unless asked for; everything else unchanged', () => {
    const t = buildTimeline([away, early, partway, real], []);
    expect(t).toHaveLength(4);
    expect(visibleEntries(t).map((e) => e.key).sort()).toEqual(['app:c3', 'app:s1']);
    expect(visibleEntries(t, true)).toHaveLength(4);
    expect(filterTimeline(t, 'connection').map((e) => e.key)).toEqual(['app:c3']);
    expect(filterTimeline(t, 'connection', true)).toHaveLength(3);
  });

  test('they never light the Settings badge, whatever the switch says', () => {
    const t = buildTimeline([away, early], []);
    expect(countNew(t, 0)).toBe(0);
  });
});
