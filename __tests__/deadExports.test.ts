/// <reference types="node" />
/**
 * Exports with no caller, and one store action whose name said the opposite
 * of what it does.
 *
 * ⚠️ DEAD CODE IN THIS REPO IS NOT HARMLESS. latestSettledOcv carried its own
 * copy of the four-hour settle rule (W2-099) - a second definition that a
 * later edit to chemistry.SETTLED_REST_S would silently leave behind - and
 * the store's deleteVehicle ARCHIVES: a caller reading the name would expect
 * the measurements gone, and they are (rightly) all kept.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import fs from 'fs';
import path from 'path';
import * as Schema from '../src/db/schema';
import * as DBStatic from '../src/db';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

describe('zero-reference exports are gone', () => {
  test('SCHEMA_VERSION, latestSettledOcv, devicesForVehicle', () => {
    expect('SCHEMA_VERSION' in Schema).toBe(false);
    expect('latestSettledOcv' in DBStatic).toBe(false);
    expect('devicesForVehicle' in DBStatic).toBe(false);
  });

  test('the per-row cloud upserts the batched pull orphaned (re-audit round 2)', () => {
    // c3fbfda moved the pull to insertCloudEstimatorStates/insertCloudLocations,
    // which keep the prune floor; these one-row variants were left with no
    // caller, for a later edit to call instead of the batched path.
    expect('upsertCloudEstimatorState' in DBStatic).toBe(false);
    expect('upsertCloudLocation' in DBStatic).toBe(false);
  });

  test('db/index.ts no longer defines its own SETTLED_REST_S (chemistry.ts is the one definition)', () => {
    expect(read('src/db/index.ts')).not.toMatch(/const SETTLED_REST_S\b/);
    expect(read('src/domain/chemistry.ts')).toMatch(/export const SETTLED_REST_S = 4 \* 3600;/);
  });
});

describe('the two kept-for-later exports name the OPEN_WORK item that will call them', () => {
  const OW = read('OPEN_WORK.md');
  test('markAlertNotified -> "Push / local notifications are NOT implemented"', () => {
    const src = read('src/db/index.ts');
    const doc = src.slice(src.lastIndexOf('/**', src.indexOf('export async function markAlertNotified')),
      src.indexOf('export async function markAlertNotified'));
    expect(doc).toMatch(/OPEN_WORK "Push \/ local notifications are NOT implemented"/);
    expect(OW).toMatch(/Push \/ local notifications are NOT implemented/);
  });
  test('signOutCloud -> "a lost anonymous identity is silent and unrecoverable"', () => {
    const src = read('src/lib/supabase.ts');
    const doc = src.slice(src.lastIndexOf('/**', src.indexOf('export async function signOutCloud')),
      src.indexOf('export async function signOutCloud'));
    expect(doc).toMatch(/OPEN_WORK .*a lost anonymous identity is silent and unrecoverable/s);
    expect(OW).toMatch(/a lost anonymous identity is silent and unrecoverable/);
  });
});

describe('the store action is archiveVehicle, because that is what it does', () => {
  let h: StoreHarness;
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    h = loadStore();
  });
  afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

  test('archiveVehicle hides the vehicle and keeps its row and measurements', async () => {
    const vid = await h.DB.createVehicle({ name: 'Civic' });
    await h.DB.upsertDevice({ device_id: '441d644f733a', vehicle_id: vid, transport: 'ble' });
    await h.DB.insertSamples('441d644f733a', [{ epochS: 1_790_000_000, volts: 12.5, amps: -0.1, tempC: 20, soc: 0.8 }]);
    await h.useApp.getState().archiveVehicle(vid);
    expect((await h.DB.listVehicles()).map((v) => v.id)).not.toContain(vid);
    expect((await h.DB.listArchivedVehicles()).map((v) => v.id)).toContain(vid);
    expect(await h.DB.listSamples('441d644f733a', 0, 2_000_000_000)).toHaveLength(1);
  });

  // RE-PINNED: the alias existed only because vehicle/[id].tsx still called it;
  // that caller now uses archiveVehicle, so the misleading name is gone entirely.
  test('no deleteVehicle remains anywhere: the action that archives is named archiveVehicle', () => {
    expect(read('src/state/store.ts')).not.toMatch(/\bdeleteVehicle\b/);
    expect(read('src/app/vehicle/[id].tsx')).not.toMatch(/\bdeleteVehicle\b/);
    expect(read('src/app/vehicle/[id].tsx')).toMatch(/archiveVehicle\(vehicle\.id\)/);
  });
});
