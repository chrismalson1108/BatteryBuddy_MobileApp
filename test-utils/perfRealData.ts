/// <reference types="node" />
/**
 * Seed a FakeSupabase with rows pulled from production (bb-read, read-only) and pull them onto a fresh phone
 * database through the REAL sync.ts, so a bench measures the rows a phone actually holds.
 *
 * Opt-in: BB_PERF_DATA=<dir> names a directory of `<device>.<table>.json` files plus vehicles.json,
 * batteries.json and devices.json (scratch data, never committed: it is a user's real location history). Each file
 * is every row of that table for that board, e.g. paged with
 *   bb-read "samples?select=*&device_id=eq.<device>&order=epoch_s&limit=1000&offset=<n>"
 * for samples, crank_events, waveforms, sample_rollups, ocv_readings, estimator_state, data_annotations,
 * location_points and device_calibration; vehicles, batteries and devices hold the rows of the vehicle under test,
 * the vehicles merged into it, and their boards.
 */
import * as fs from 'fs';
import * as path from 'path';
import { FakeSupabase } from './fakeSupabase';

export const PERF_DIR = process.env.BB_PERF_DATA ?? '';

const TABLES = ['samples', 'crank_events', 'waveforms', 'sample_rollups', 'ocv_readings', 'estimator_state',
  'data_annotations', 'location_points', 'device_calibration'];

export function realCloud(dir: string, devices: string[], nowMs: number): { cloud: FakeSupabase; owner: string } {
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Record<string, any>[];
  const vehicles = read('vehicles.json');
  const owner = vehicles[0].owner_id as string;
  const cloud = new FakeSupabase({
    userId: owner, clock: () => nowMs,
    primaryKeys: { devices: 'device_id' },
  });
  cloud.seed('vehicles', vehicles);
  cloud.seed('batteries', read('batteries.json'));
  cloud.seed('devices', read('devices.json'));
  for (const d of devices) {
    for (const t of TABLES) {
      const f = `${d}.${t}.json`;
      if (fs.existsSync(path.join(dir, f))) cloud.seed(t, read(f));
    }
  }
  return { cloud, owner };
}
