/// <reference types="node" />
/**
 * The crash report, from the connect that reads it to the cloud and the export.
 *
 * ⚠️ DECODING IT IS HALF THE JOB. DeviceInfo is static for the boot and read on
 * every connect, so the report is visible on the diagnostics screen only while
 * somebody stands at the car - and the question it answers ("which task
 * starved, every time, ~11 s after a sync") is a question about HUNDREDS of
 * resets. It has to land on the 'up' row it explains, survive an old-schema
 * phone's migration, reach the mirror without breaking a project that has not
 * applied 20261001190000, and appear in the archive with names.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import fs from 'fs';
import path from 'path';
import FW from './fixtures/firmware_vectors.json';
import { MIGRATIONS, CONNECTION_PRAGMAS } from '../src/db/schema';
import { runMigrations, crashColumns } from '../src/db';
import { openDatabaseAsync } from '../test-utils/expoSqliteShim';
import { decodeDeviceInfo } from '../src/device/codec';
import { buildExport, type ExportInput } from '../src/domain/exportBuilder';
import { DEFAULT_SELECTION } from '../src/domain/exportSelection';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID, fakeStatus } from '../test-utils/fakeTransport';
import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';

const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));
const GOLDEN = decodeDeviceInfo(unhex(FW.vectors.deviceInfoCrash.hex)).lastReset!;
const CRASH_COLS = ['crash_flags', 'loop_phase', 'ble_phase', 'sampler_phase', 'bulk_op',
  'exc_pc', 'ds_since_connect', 'ds_since_bulk'];

describe('local schema v18: link_events gains the crash columns', () => {
  test('a phone at the previous version migrates, and its old rows read NULL', async () => {
    const d = await openDatabaseAsync('t');
    await d.execAsync(CONNECTION_PRAGMAS);
    const prev = MIGRATIONS.length - 1;
    for (let v = 0; v < prev; v++) await d.execAsync(MIGRATIONS[v]);
    await d.execAsync(`PRAGMA user_version = ${prev}`);
    await d.runAsync(
      "INSERT INTO link_events (device_id,epoch_s,event,reason,reset_reason,uptime_ms) VALUES ('441d645096ae',1790000000,'up','boot',6,11000)");

    await runMigrations(d as any);

    const cols = (await d.getAllAsync<{ name: string }>('PRAGMA table_info(link_events)')).map((c) => c.name);
    for (const c of CRASH_COLS) expect(cols).toContain(c);
    const row = await d.getFirstAsync<Record<string, unknown>>('SELECT * FROM link_events');
    for (const c of CRASH_COLS) expect(row![c]).toBeNull();
    expect(row!.reset_reason).toBe(6);
  });
});

describe('crashColumns: the report as columns', () => {
  test('the golden: every field, deciseconds as on the wire', () => {
    expect(crashColumns(GOLDEN)).toEqual({
      crash_flags: 0x8f, loop_phase: 4, ble_phase: 13, sampler_phase: 2, bulk_op: 3,
      exc_pc: 0x400d2130, ds_since_connect: 110, ds_since_bulk: 103,
    });
  });

  test('no report (firmware before 0.29): all NULL', () => {
    for (const v of Object.values(crashColumns(null))) expect(v).toBeNull();
  });

  test('a report without CRUMBS_VALID: the zero phases are NOT stored as Idle/None/Top', () => {
    const c = crashColumns({ ...GOLDEN, resetReason: 1, flags: 0x01, crumbsValid: false,
      starvedLoop: false, wasConnected: false, coreSummaryOk: false, excPc: null,
      loopPhase: 0, blePhase: 0, samplerPhase: 0, bulkOp: 0, sinceConnectS: null, sinceBulkS: null });
    expect(c).toEqual({ crash_flags: 1, loop_phase: null, ble_phase: null, sampler_phase: null,
      bulk_op: null, exc_pc: null, ds_since_connect: null, ds_since_bulk: null });
  });
});

describe("the 'up' row carries the report read on that connect", () => {
  let h: StoreHarness;
  const tick = () => new Promise<void>((r) => setImmediate(r));
  const settle = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
  const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    FakeTransport.reset();
    h = loadStore();
  });
  afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

  test('a 0.29 board: the crash columns are filled and the reason names where it died', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', info: { firmware: '0.29.0', lastReset: GOLDEN } }));
    fake.status = fakeStatus({ lastErrorCode: 6, uptimeMs: 4_100 });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();

    const [up] = (await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0)).filter((r) => r.event === 'up');
    expect(up).toMatchObject({
      reset_reason: 6, uptime_ms: 4_100, crash_flags: 0x8f, loop_phase: 4, ble_phase: 13,
      sampler_phase: 2, bulk_op: 3, exc_pc: 0x400d2130, ds_since_connect: 110, ds_since_bulk: 103,
    });
    expect(up.reason).toMatch(/crash=TASK_WDT in=BleBulk\/NotifyBulk\/WaitDrdy starved=loopTask/);
  });

  test("Chris's 0.25.0 board: no report, every crash column NULL", async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    fake.status = fakeStatus({ lastErrorCode: 0, uptimeMs: 233_066 });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();

    const [up] = (await h.DB.listLinkEvents(FAKE_DEVICE_ID, 0)).filter((r) => r.event === 'up');
    for (const c of CRASH_COLS) expect((up as any)[c]).toBeNull();
    expect(up.reason).not.toMatch(/crash=/);
  });
});

describe('linkEventRow sends the crash columns only when reported', () => {
  function sync(): typeof import('../src/lib/sync') {
    let s!: typeof import('../src/lib/sync');
    jest.isolateModules(() => {
      // The store harness above replaces sync.ts with a jest.fn module for the
      // rest of this file; the mapper under test is the real one.
      jest.dontMock('../src/lib/sync');
      jest.doMock('../src/lib/supabase', () => supabaseModule(new FakeSupabase()));
      jest.doMock('../src/state/store', () => ({ useApp: { getState: () => ({ transport: null, activeDeviceId: null }) } }));
      s = require('../src/lib/sync');
    });
    return s;
  }
  const base = { device_id: '441d645096ae', epoch_s: 1_790_000_000, event: 'up', reason: 'boot',
                 reset_reason: 6, uptime_ms: 4_100 };

  test('a 0.29 up carries all eight', () => {
    const r = sync().linkEventRow({ ...base, ...crashColumns(GOLDEN) }, 'owner-1');
    expect(Object.keys(r).sort()).toEqual([...CRASH_COLS, 'device_id', 'epoch_s', 'event', 'owner_id',
      'reason', 'reset_reason', 'uptime_ms'].sort());
    expect(r.exc_pc).toBe(0x400d2130);
  });

  test('a 0.25 up carries none, so it still matches a project without 20261001190000', () => {
    const r = sync().linkEventRow({ ...base, ...crashColumns(null) }, 'owner-1');
    for (const c of CRASH_COLS) expect(c in r).toBe(false);
  });

  test('the migration file adds every one of them, exc_pc as bigint, with the deploy-order note', () => {
    const sql = fs.readFileSync(path.join(process.cwd(),
      'supabase/migrations/20261001190000_link_events_crash_report.sql'), 'utf8');
    for (const c of CRASH_COLS) {
      expect(sql).toMatch(new RegExp(`add column if not exists ${c}\\b`));
      expect(sql).toMatch(new RegExp(`comment on column public\\.link_events\\.${c} is`));
    }
    expect(sql).toMatch(/add column if not exists exc_pc\s+bigint/);
    expect(sql).toMatch(/DEPLOY ORDER/);
    expect(sql).toMatch(/refused until this is applied, and stay on the phone and retry/);
  });
});

describe('the export: samples/*-link.csv gains the report, with names', () => {
  const input = (): ExportInput => ({
    generatedAt: new Date('2026-10-01T12:00:00Z'), appVersion: 'test',
    vehicles: [{ id: 'v1', name: 'Civic', make: null, model: null, year: null, vin: null, plate: null, archived_at: null }],
    batteries: [],
    devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: '0.29.0', transport: 'ble' }],
    cranks: {}, waveforms: {}, ocv: {}, rollups: {}, estimator: {}, alerts: [],
    samples: { dev1: [{ epoch_s: 1_790_000_000, volts: 12.5, amps: -0.05, temp_c: 21, soc: 0.7 }] },
    linkEvents: { dev1: [
      { epoch_s: 1_790_000_010, event: 'down', reason: 'link lost', reset_reason: null, uptime_ms: null },
      { epoch_s: 1_790_000_020, event: 'up', reason: 'boot', reset_reason: 6, uptime_ms: 4_100, ...crashColumns(GOLDEN) },
    ] },
  } as unknown as ExportInput);

  test('header and the golden row, cell by cell; the down row is blank, not zero', () => {
    const es = buildExport({ ...DEFAULT_SELECTION, kinds: ['samples'] }, input());
    const csv = new TextDecoder().decode(es.find((e) => e.name === 'samples/civic-link.csv')!.data).split('\n');
    const head = csv[0].split(',');
    expect(head).toEqual(['epoch_s', 'iso', 'event', 'reason', 'reset_reason', 'uptime_ms',
      'crash_flags', 'starved_task', 'loop_phase', 'ble_phase', 'sampler_phase', 'bulk_op',
      'exc_pc', 'coredump_stale', 's_since_connect', 's_since_bulk']);
    const cell = (line: string, col: string) => line.split(',')[head.indexOf(col)];
    const up = csv[2];
    expect(cell(up, 'crash_flags')).toBe('143');
    expect(cell(up, 'starved_task')).toBe('loopTask');
    expect(cell(up, 'loop_phase')).toBe('4 BleBulk');
    expect(cell(up, 'ble_phase')).toBe('13 NotifyBulk');
    expect(cell(up, 'sampler_phase')).toBe('2 WaitDrdy');
    expect(cell(up, 'bulk_op')).toBe('3 Samples');
    expect(cell(up, 'exc_pc')).toBe('0x400d2130');
    expect(cell(up, 'coredump_stale')).toBe('0');
    expect(cell(up, 's_since_connect')).toBe('11');
    expect(cell(up, 's_since_bulk')).toBe('10.3');
    const down = csv[1];
    for (const c of ['crash_flags', 'starved_task', 'loop_phase', 'exc_pc', 'coredump_stale', 's_since_bulk']) {
      expect(cell(down, c)).toBe('');
    }
  });

  test('the README names the columns and says where the names come from', () => {
    const es = buildExport({ ...DEFAULT_SELECTION, kinds: ['samples'] }, input());
    const readme = new TextDecoder().decode(es.find((e) => e.name === 'README.txt')!.data);
    expect(readme).toMatch(/crash_flags/);
    expect(readme).toMatch(/firmware 0\.29/);
  });
});

describe('the diagnostics screen shows the card (source pin: no screen harness renders it)', () => {
  // ⚠️ A PIN, NOT A RENDER. Nothing in this repo renders an expo-router screen
  // under jest; describeLastReset's words are tested in crashReport.test.ts,
  // and this only proves the screen asks for them from the DeviceInfo it read.
  // Opening Diagnostics on a 0.29 board after a reset is the real check.
  const src = fs.readFileSync(path.join(process.cwd(), 'src/app/diagnostics.tsx'), 'utf8');
  test('a Last reset card, fed by info.lastReset', () => {
    expect(src).toMatch(/<SectionHeader title="Last reset" \/>/);
    expect(src).toMatch(/describeLastReset\(info\.lastReset\)/);
    expect(src).toMatch(/\{info \? <LastResetCard info=\{info\} \/> : null\}/);
  });
});
