/// <reference types="node" />
/**
 * OPEN_WORK E45 A3: Luke's Camry ("Luke v2.2", vehicle ca558784) across its battery swap of 2026-11-16 18:55Z, from
 * real rows (__tests__/fixtures/lukeSwap_2026-11-20.json.gz, bb-read, read-only), seeded through src/db's own writers
 * the way a cloud pull stores them (sync.ts pullDevice): each crank under the battery_id its cloud row carries, OCV rows
 * through recordOcv, estimator reads and calibration snapshots through their restore writers, annotations as rows.
 *
 * What it holds: the three vehicles (the two merged ones point at Luke v2.2), all four battery rows (the OLD battery
 * d836d453 removed 1794855362, the NEW c6a66965 installed 1794855327; the merged vehicles' two rows are the same old
 * battery on earlier boards), every start of the three boards, every OCV row, annotation and calibration snapshot,
 * and - cfae only - the log and the estimator reads around the swap (the fixture's `window`).
 */
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

export const LUKE = {
  vehicle: 'ca558784-c258-4665-9dbc-5a0746aa5190',
  board: '1c8f5733cfae',
  earlierBoards: ['441d644f733a', '1cc3abf50692'],
  oldBattery: 'd836d453-471a-4aab-8cf8-ae348e0c42c4',
  newBattery: 'c6a66965-caac-440a-9e3d-55c689fc4f18',
  /** The new battery's installed_at (18:55:27Z) and the old one's removed_at (18:56:02Z), 2026-11-16. */
  installedS: 1794855327,
  removedS: 1794855362,
} as const;

export type LukeRows = Record<string, any>;

/** The committed fixture, samples as objects. */
export function loadLukeSwap(file = path.join(__dirname, '../__tests__/fixtures/lukeSwap_2026-11-20.json.gz')): LukeRows {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  for (const k of Object.keys(raw)) {
    const v = raw[k];
    if (v && Array.isArray(v.cols) && Array.isArray(v.rows)) {
      raw[k] = v.rows.map((r: unknown[]) => Object.fromEntries(v.cols.map((c: string, i: number) => [c, r[i]])));
    }
  }
  return raw;
}

const cloudEstimatorRow = (r: any) => ({
  device_id: r.device_id, read_at: r.read_at, anchored: r.anchored ? 1 : 0,
  trip_chg_as: r.trip_chg_as ?? null, trip_dsg_as: r.trip_dsg_as ?? null,
  gains_chg: r.gains_chg ?? null, gains_dsg: r.gains_dsg ?? null,
  last_ocv_volts: r.last_ocv_volts ?? null, last_ocv_temp_c: r.last_ocv_temp_c ?? null,
  last_ocv_epoch: r.last_ocv_epoch ?? null, last_ocv_rested_s: r.last_ocv_rested_s ?? null,
  state_saved_at: r.state_saved_at ?? null, reboots: r.reboots ?? null, rated_cca: r.rated_cca ?? null,
  ocv_method: r.ocv_method ?? null, ocv_v0: r.ocv_v0 ?? null, ocv_v1: r.ocv_v1 ?? null,
  ocv_v2: r.ocv_v2 ?? null, ocv_extrapolated: r.ocv_extrapolated ?? null,
  park_as: r.park_as ?? null, park_seconds: r.park_seconds ?? null,
  park_rest_as: r.park_rest_as ?? null, park_rest_seconds: r.park_rest_seconds ?? null,
  park_open: r.park_open == null ? null : (r.park_open ? 1 : 0),
  capacity_ah: r.capacity_ah ?? null,
  park_rest_net: r.park_rest_net == null ? null : (r.park_rest_net ? 1 : 0),
  flags: r.flags ?? null, anchor_byte: r.anchor_byte ?? null, firmware: r.firmware ?? null,
  min_free_heap: r.min_free_heap ?? null, fs_free_blocks: r.fs_free_blocks ?? null, fs_free_min_blocks: r.fs_free_min_blocks ?? null,
  waves_stored: r.waves_stored ?? null, last_save_result: r.last_save_result ?? null, saves_refused: r.saves_refused ?? null,
});

const crankOf = (c: any) => ({
  seq: c.seq, uptimeMs: c.uptime_ms, epochS: c.epoch_s, vRest: c.v_rest, vMin: c.v_min, iPeak: c.i_peak,
  durationMs: c.duration_ms, rInt: c.r_int, ccaEst: c.cca_est, tempC: c.temp_c, sampleCount: c.sample_count, flags: c.flags,
  bucketMs: c.bucket_ms ?? null, prePoints: c.pre_points ?? 0, vMax: c.v_max ?? null, iMax: c.i_max ?? null,
  iAtVmin: c.i_at_vmin ?? null, tVminMs: c.t_vmin_ms ?? null, tIpeakMs: c.t_ipeak_ms ?? null,
  tRecoverMs: c.t_recover_ms ?? null, tCatchMs: c.t_catch_ms ?? null,
});

/** Seed the real rows into the (fresh) database `DB` is bound to. */
export async function seedLukeSwap(DB: typeof import('../src/db'), fx: LukeRows): Promise<void> {
  const { measuredRInt } = require('../src/device/contract') as typeof import('../src/device/contract');
  // The main vehicle first: the merged ones point at it.
  const vehicles = [...fx.vehicles].sort((a: any, b: any) => (a.merged_into == null ? -1 : 0) - (b.merged_into == null ? -1 : 0));
  for (const v of vehicles) await DB.createVehicle({ id: v.id, name: v.name });
  for (const v of vehicles) if (v.merged_into) await DB.setVehicleMergedInto(v.id, v.merged_into);
  for (const b of fx.batteries) {
    await DB.createBattery({
      id: b.id, vehicle_id: b.vehicle_id, device_id: b.device_id, chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah,
      group_size: b.group_size, installed_at: b.installed_at, baseline_resistance: b.baseline_resistance, baseline_source: b.baseline_source,
      rated_cca_source: b.rated_cca_source ?? null, rating_standard: b.rating_standard ?? null,
    });
    if (b.removed_at != null) await DB.updateBattery(b.id, { removed_at: b.removed_at });
  }
  for (const d of fx.devices) {
    await DB.upsertDevice({
      device_id: d.device_id, vehicle_id: d.vehicle_id, firmware: d.firmware, hardware: d.hardware, transport: d.transport ?? 'ble',
      last_seen_at: d.last_seen_at, ...(d.device_id === LUKE.board ? { peripheral_id: 'p-cfae' } : {}),
    } as any);
  }
  const db = await DB.db();
  for (const id of [LUKE.board, ...LUKE.earlierBoards]) {
    const cranks: any[] = fx[`cranks_${id}`] ?? [];
    const byBattery = new Map<string | null, any[]>();
    for (const c of cranks) {
      const k = c.battery_id ?? null;
      (byBattery.get(k) ?? byBattery.set(k, []).get(k)!).push(c);
    }
    for (const [bid, group] of byBattery) {
      await DB.insertCranks(id, bid == null ? null : { id: bid, startEpoch: null },
        group.map((c) => ({ ...crankOf(c), rInt: measuredRInt(c.r_int) })) as any);
    }
    if (cranks.length) await DB.adoptPulledCaptureRevs(id, cranks);
    for (const o of fx[`ocv_${id}`] ?? []) {
      await DB.recordOcv(id, {
        epochS: o.epoch_s, volts: o.volts, tempC: o.temp_c, soc: o.soc, restedS: o.rested_s,
        socMethod: o.soc_method ?? null, firmware: o.firmware ?? null,
      }, 0);
    }
    const est = fx[`est_${id}`] ?? [];
    if (est.length) await DB.insertCloudEstimatorStates(est.map(cloudEstimatorRow) as any);
    const cal = fx[`cal_${id}`] ?? [];
    if (cal.length) await DB.insertCloudCalibrations(cal);
    for (const a of fx[`ann_${id}`] ?? []) {
      await DB.insertAnnotationIfAbsent({
        id: a.id, device_id: a.device_id, kind: a.kind, from_s: a.from_s, to_s: a.to_s, source: a.source, detector: a.detector ?? null,
        detector_version: a.detector_version ?? null, params: a.params ?? null, note: a.note ?? null, retracted_at: a.retracted_at ?? null,
        created_at: a.created_at ?? 0, updated_at: a.updated_at ?? 0,
      } as any);
    }
    const samples: any[] = fx[`samples_${id}`] ?? [];
    if (samples.length) {
      await DB.insertSamples(id, samples.filter((s) => s.volts != null && s.amps != null)
        .map((s) => ({ epochS: s.epoch_s, volts: s.volts, amps: s.amps, tempC: s.temp_c, soc: s.soc })));
    }
  }
  void db;
}
