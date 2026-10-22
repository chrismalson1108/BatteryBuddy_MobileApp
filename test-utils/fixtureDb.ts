/// <reference types="node" />
/**
 * Seed a store harness's database (test-utils/storeHarness loadStore) with a real bbfx fixture, through
 * src/db's own writers, so the REAL refreshFleet runs on real rows (F1: the fast-start equality test and
 * the refresh timings).
 *
 * What the phone would hold is approximated, not reproduced: samples, cranks and OCV rows on the BOARD
 * clock (what the phone stores), estimator and calibration reads on the phone clock as pulled, the
 * fixture's annotations as 'analysis' rows. Waveforms are not loaded (refreshFleet never reads them).
 * Good for "same inputs, same outputs" comparisons; it makes no accuracy claim.
 */
import { loadFixture } from '../test-support/backtest/load';
import type { Fixture } from '../test-support/backtest/types';
import type { StoreHarness } from './storeHarness';

export interface SeededFixture {
  fx: Fixture;
  vehicleId: string;
  batteryId: string;
  deviceId: string;
  /** The fixture's last sample (board clock) + 600 s: a clock to run refreshFleet at. */
  nowS: number;
}

/** The fixture's last sample with volts and amps (board clock) + 600 s: the clock seedFixture's nowS names. */
export function fixtureClockS(name: string): number {
  const fx = loadFixture(name);
  let last = 0;
  for (const s of fx.samples) if (s.volts != null && s.amps != null && s.board_epoch_s > last) last = s.board_epoch_s;
  return last + 600;
}

export async function seedFixture(h: StoreHarness, name: string): Promise<SeededFixture> {
  const fx = loadFixture(name);
  const DB = h.DB;
  const id = fx.header.device;
  const b = fx.header.battery;
  const vehicleId = await DB.createVehicle({ name: `Fixture ${id.slice(-4)}` });
  const batteryId = await DB.createBattery({
    vehicle_id: vehicleId, chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah, installed_at: b.installed_at,
  });
  const tl = fx.header.firmware_timeline;
  const firmware = tl.length ? tl[tl.length - 1].version.split('/').pop()! : null;
  await DB.upsertDevice({ device_id: id, vehicle_id: vehicleId, transport: 'ble', peripheral_id: 'p1', firmware });
  const samples = fx.samples
    .filter((s) => s.volts != null && s.amps != null)
    .map((s) => ({ epochS: s.board_epoch_s, volts: s.volts!, amps: s.amps!, tempC: s.temp_raw, soc: s.soc }));
  await DB.insertSamples(id, samples);
  await DB.insertCranks(id, batteryId, fx.cranks.map(({ batteryId: _b, ctx: _c, row: _r, ...c }) => c));
  await DB.insertCloudEstimatorStates(fx.estimator.map(({ last_ocv_epoch_true_s: _a, state_saved_at_true_s: _s, last_ocv_temp_frozen: _f, ...r }) => r));
  await DB.insertCloudCalibrations(fx.calibration.map(({ firmware: _fw, ...c }) => ({ ...c, device_id: id })));
  const d = await DB.db();
  for (const r of fx.ocvReadings) {
    await d.runAsync(
      'INSERT OR REPLACE INTO ocv_readings (device_id,epoch_s,volts,temp_c,soc,rested_s,soc_method,firmware) VALUES (?,?,?,?,?,?,?,?)',
      [id, r.epoch_s, r.volts, r.temp_c, r.soc, r.rested_s, r.soc_method ?? null, r.firmware ?? null]);
  }
  for (const a of fx.annotations) {
    // The repository's id rule (`${device}:${kind}:${from_s}`); a second row with the same id is the same fault.
    await DB.insertAnnotationIfAbsent({
      id: `${id}:${a.kind}:${a.from_s}`, device_id: id, kind: a.kind, from_s: a.from_s, to_s: a.to_s, source: 'analysis', detector: null,
      detector_version: null, params: a.params ?? null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
    });
  }
  return { fx, vehicleId, batteryId, deviceId: id, nowS: fixtureClockS(name) };
}
