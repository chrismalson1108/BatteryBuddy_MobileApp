/**
 * Local ⇄ cloud sync.
 *
 * Direction of authority: the PHONE is the source of truth. It holds everything
 * the device ever reported; the cloud is a mirror that exists so a second phone
 * and a server-side notifier can see the same rows. So push is the primary
 * path, and pull only fills in vehicles this phone has never seen.
 *
 * Every write is an idempotent upsert on a natural key — (device_id, seq) for
 * crank events, (device_id, hour_s) for rollups. Re-running a sync can
 * therefore never double-count anything, which matters because a sync that is
 * interrupted halfway is the normal case, not the exception.
 */

import * as DB from '../db';
import { ensureSession, isCloudConfigured, supabase } from './supabase';

export interface SyncResult {
  pushed: { vehicles: number; batteries: number; cranks: number; rollups: number; alerts: number;
            waveforms: number; samples: number; ocv: number };
  pulled: { vehicles: number };
  skipped?: string;
}

const CHUNK = 500;

async function upsertChunked(table: string, rows: any[], onConflict: string): Promise<number> {
  const sb = supabase();
  if (!sb || rows.length === 0) return 0;
  let n = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const { error } = await sb.from(table).upsert(slice, { onConflict });
    if (error) throw new Error(`${table}: ${error.message}`);
    n += slice.length;
  }
  return n;
}

export async function syncToCloud(): Promise<SyncResult> {
  const empty: SyncResult['pushed'] = { vehicles: 0, batteries: 0, cranks: 0, rollups: 0, alerts: 0,
                                        waveforms: 0, samples: 0, ocv: 0 };

  if (!isCloudConfigured()) {
    return { pushed: empty, pulled: { vehicles: 0 }, skipped: 'Cloud sync is not configured' };
  }
  const ownerId = await ensureSession();
  if (!ownerId) {
    return { pushed: empty, pulled: { vehicles: 0 }, skipped: 'No cloud session' };
  }
  const sb = supabase()!;

  // ⚠️ IF THE OWNER CHANGED, EVERY WATERMARK IS ABOUT SOMEBODY ELSE'S MIRROR.
  // They record what the CLOUD holds, keyed by (scope, device) and not by who
  // owns it - so after signing into a different account the marks are still
  // high and the push skips everything already uploaded for the previous owner.
  // The new account would receive only what is recorded from that moment on,
  // while the app reports a clean sync throughout. A full re-upload is the
  // correct response and an upsert makes it harmless.
  //
  // This also covers the case that matters most: linking an anonymous session
  // to an email KEEPS the uid, so nothing resets and the existing mirror is
  // simply adopted - which is the entire reason linking was chosen over
  // creating a new account.
  const knownOwner = await DB.syncOwner();
  if (knownOwner !== ownerId) {
    await DB.resetSyncWatermarks();
    await DB.setSyncOwner(ownerId);
  }

  /* ------------------------------ push ------------------------------ */

  const vehicles = await DB.listVehicles();
  const pushedVehicles = await upsertChunked('vehicles',
    vehicles.map((v) => ({
      id: v.id, owner_id: ownerId, name: v.name, make: v.make, model: v.model,
      year: v.year, vin: v.vin, plate: v.plate, color: v.color,
      created_at: v.created_at, updated_at: v.updated_at,
    })), 'id');

  const devices = await DB.listDevices();
  await upsertChunked('devices',
    devices.map((d) => ({
      device_id: d.device_id, owner_id: ownerId, vehicle_id: d.vehicle_id,
      label: d.label, firmware: d.firmware, hardware: d.hardware,
      transport: d.transport, last_seen_at: d.last_seen_at,
      clock_epoch_s: d.clock_epoch_s, clock_uptime_ms: d.clock_uptime_ms,
      created_at: d.created_at,
    })), 'owner_id,device_id');

  let pushedBatteries = 0, pushedCranks = 0, pushedRollups = 0;
  let pushedWaveforms = 0, pushedSamples = 0, pushedOcv = 0;

  for (const v of vehicles) {
    const history = await DB.batteryHistory(v.id);
    pushedBatteries += await upsertChunked('batteries',
      history.map((b) => ({
        id: b.id, owner_id: ownerId, vehicle_id: b.vehicle_id, device_id: b.device_id,
        chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah,
        reserve_capacity_min: b.reserve_capacity_min, group_size: b.group_size,
        brand: b.brand, part_number: b.part_number, barcode_raw: b.barcode_raw,
        date_code: b.date_code, manufactured_at: b.manufactured_at,
        installed_at: b.installed_at, removed_at: b.removed_at,
        baseline_resistance: b.baseline_resistance, baseline_source: b.baseline_source,
        notes: b.notes, created_at: b.created_at, updated_at: b.updated_at,
      })), 'id');

    const device = await DB.getDeviceForVehicle(v.id);
    if (!device) continue;
    const current = await DB.currentBattery(v.id);

    // ⚠️ INCREMENTAL, PAST A WATERMARK. This read every crank ever recorded on
    // every run - correct, because the upsert is idempotent, but O(all data) on
    // a push that now happens automatically after each device sync rather than
    // when somebody presses a button. Oldest-first so a partial upload still
    // moves the mark forward instead of retrying from zero for ever.
    const crankMark = await DB.syncWatermark('cranks', device.device_id);
    const cranks = await DB.listCranksForSyncSince(device.device_id, crankMark, 500);
    pushedCranks += await upsertChunked('crank_events',
      cranks.map((c) => ({
        owner_id: ownerId, device_id: device.device_id, seq: c.seq,
        // The battery this crank was recorded against, NOT the current one:
        // after a replacement the old battery’s cranks must stay attributed to it,
        // or the new battery inherits a worn baseline and its SoH reads low.
        battery_id: c.batteryId ?? current?.id ?? null,
        epoch_s: c.epochS, uptime_ms: c.uptimeMs,
        v_rest: c.vRest, v_min: c.vMin, i_peak: c.iPeak,
        duration_ms: c.durationMs, r_int: c.rInt, cca_est: c.ccaEst,
        temp_c: c.tempC, sample_count: c.sampleCount, flags: c.flags,
        // contract v2. Null on a v1 device and left null here rather than
        // defaulted - 0 A of peak charge and 0 ms to the minimum are both real
        // readings, so a default would fabricate measurements in the cloud.
        bucket_ms: c.bucketMs, pre_points: c.prePoints,
        v_max: c.vMax, i_max: c.iMax, i_at_vmin: c.iAtVmin,
        t_vmin_ms: c.tVminMs, t_ipeak_ms: c.tIpeakMs,
        t_recover_ms: c.tRecoverMs, t_catch_ms: c.tCatchMs,
      })), 'owner_id,device_id,seq');
    // Only after the upsert resolved. A throw above leaves the mark alone and
    // the next run re-sends, which an upsert makes free.
    if (cranks.length) {
      await DB.setSyncWatermark('cranks', device.device_id,
        cranks.reduce((m, c) => Math.max(m, c.seq), crankMark));
    }

    // ⚠️ THE WAVEFORM IS THE ONLY THING HERE THAT CANNOT BE RE-COLLECTED, and
    // it lived on one phone. Pushed AFTER the crank rows because
    // waveforms_crank_fk references (owner_id, device_id, seq) - upserting a
    // waveform first fails the foreign key, and chunked upserts mean that
    // failure would land mid-batch.
    //
    // Only waveforms the phone has actually downloaded exist locally, so this
    // is naturally incremental: tapping a crank fetches its trace, and the next
    // sync mirrors it.
    const waveRows: any[] = [];
    for (const c of cranks) {
      const pts = await DB.getWaveform(device.device_id, c.seq);
      if (!pts?.length) continue;
      waveRows.push({
        owner_id: ownerId, device_id: device.device_id, seq: c.seq,
        // Same [tMs, volts, amps] packing the phone uses. A transform here is
        // where a unit error would enter, and this data path has already
        // shipped one of those.
        points: pts.map((p) => [Math.round(p.tMs * 1000) / 1000, p.volts, p.amps]),
        n_points: pts.length,
      });
    }
    pushedWaveforms += await upsertChunked('waveforms', waveRows, 'owner_id,device_id,seq');

    // Rested open-circuit readings. Sparse by construction - a handful a week -
    // so these go up whole rather than rolled up.
    const ocv = await DB.listOcv(device.device_id, 0, 2000);
    pushedOcv += await upsertChunked('ocv_readings',
      ocv.map((o) => ({
        owner_id: ownerId, device_id: device.device_id, epoch_s: o.epoch_s,
        volts: o.volts, temp_c: o.temp_c, soc: o.soc, rested_s: o.rested_s,
      })), 'owner_id,device_id,epoch_s');

    // ⚠️ RAW SAMPLES NOW GO UP TOO, BUT ONLY A WINDOW. The original reasoning -
    // half a million rows a year, and the long-range charts read the rollups -
    // is still right for the charts and wrong for the case it did not consider:
    // the minute-by-minute log around a crank, which is what an engineer
    // actually inspects. So the last 30 days are mirrored and the cloud table
    // is documented as a window store, not an archive.
    const sampleCutoff = Math.floor(Date.now() / 1000) - 30 * 86400;
    const samples = await DB.listSamples(device.device_id, sampleCutoff);
    pushedSamples += await upsertChunked('samples',
      samples.map((sm) => ({
        owner_id: ownerId, device_id: device.device_id, epoch_s: sm.epoch_s,
        volts: sm.volts, amps: sm.amps, temp_c: sm.temp_c, soc: sm.soc,
      })), 'owner_id,device_id,epoch_s');

    // Rollups stay: they are what the long-range charts read.
    const rollMark = await DB.syncWatermark('rollups', device.device_id);
    const rollups = await DB.listRollups(device.device_id, rollMark);
    pushedRollups += await upsertChunked('sample_rollups',
      rollups.map((r) => ({
        owner_id: ownerId, device_id: device.device_id, hour_s: r.hour_s,
        v_min: r.v_min, v_max: r.v_max, v_avg: r.v_avg,
        a_min: null, a_max: null, a_avg: r.a_avg,
        temp_avg: r.temp_avg, soc_avg: r.soc_avg, n: 1,
      })), 'owner_id,device_id,hour_s');
    if (rollups.length) {
      // Minus one hour: the newest rollup bucket is still being filled, so
      // excluding it on the next run would freeze it at its partial value.
      await DB.setSyncWatermark('rollups', device.device_id,
        Math.max(0, rollups.reduce((m, r) => Math.max(m, r.hour_s), rollMark) - 3600));
    }

    const ocvMark = await DB.syncWatermark('ocv', device.device_id);
    if (pushedOcv) await DB.setSyncWatermark('ocv', device.device_id, Math.floor(Date.now() / 1000));
    void ocvMark;
  }

  const alerts = await DB.listAlerts(true);
  const pushedAlerts = await upsertChunked('alerts',
    alerts.map((a) => ({
      id: a.id, owner_id: ownerId, vehicle_id: a.vehicle_id, device_id: a.device_id,
      kind: a.kind, severity: a.severity, title: a.title, body: a.body,
      created_at: a.created_at, acknowledged_at: a.acknowledged_at,
      snoozed_until: a.snoozed_until, notified_at: a.notified_at,
    })), 'id');

  /* ------------------------------ pull ------------------------------ */
  // Only vehicles this phone has never seen — including ones shared with us by
  // another owner. Existing local rows are NOT overwritten: the phone that took
  // the reading knows more about it than the mirror does.

  let pulled = 0;
  const localIds = new Set(vehicles.map((v) => v.id));
  const { data: remote, error } = await sb
    .from('vehicles')
    .select('id,name,make,model,year,vin,plate,color,created_at,updated_at')
    .is('deleted_at', null);
  if (error) throw new Error(`pull vehicles: ${error.message}`);

  for (const r of remote ?? []) {
    if (localIds.has(r.id)) continue;
    await DB.createVehicle({
      id: r.id, name: r.name, make: r.make, model: r.model, year: r.year,
      vin: r.vin, plate: r.plate, color: r.color,
    });
    pulled++;
  }

  return {
    pushed: {
      vehicles: pushedVehicles, batteries: pushedBatteries,
      cranks: pushedCranks, rollups: pushedRollups, alerts: pushedAlerts,
      waveforms: pushedWaveforms, samples: pushedSamples, ocv: pushedOcv,
    },
    pulled: { vehicles: pulled },
  };
}
