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
import { isTransportFailure, remoteDeviceIsFresher } from '../domain/transport';
// Imported lazily inside the function would be cleaner, but sync.ts is not a
// React module and the store has no import cycle back to it.
import { useApp } from '../state/store';
import { Command } from '../device/contract';
import { selectPaged } from './paged';

export { isTransportFailure };

export interface SyncResult {
  pushed: { vehicles: number; batteries: number; cranks: number; rollups: number; alerts: number;
            waveforms: number; samples: number; ocv: number };
  pulled: { vehicles: number; cranks: number; waveforms: number; ocv: number };
  skipped?: string;
}

const CHUNK = 500;
const NOTHING_PULLED = { vehicles: 0, cranks: 0, waveforms: 0, ocv: 0 };

/**
 * Retry a transport failure, never a rejection.
 *
 * ⚠️ postgrest-js RESOLVES WITH `{ error }` INSTEAD OF THROWING, INCLUDING FOR
 * A FAILED FETCH. So a retry wrapper that only catches exceptions would never
 * see the single failure class worth retrying — it has to inspect the resolved
 * value as well. This is the same trap that makes a discarded `.rpc()` result
 * fail in total silence.
 *
 * Three attempts at 0ms, 400ms, 1200ms. Short on purpose: the caller already
 * holds the push mutex and the 60-second poll is queued behind it.
 */
async function withRetry<T extends { error: { message: string } | null }>(
  fn: () => PromiseLike<T>,
): Promise<T> {
  let last: T | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: T;
    try {
      res = await fn();
    } catch (e: any) {
      // A thrown transport failure is the same event; anything else is real.
      if (!isTransportFailure(e?.message ?? String(e)) || attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, attempt === 0 ? 400 : 1200));
      continue;
    }
    if (!res.error || !isTransportFailure(res.error.message)) return res;
    last = res;
    if (attempt < 2) await new Promise((r) => setTimeout(r, attempt === 0 ? 400 : 1200));
  }
  return last as T;
}

async function upsertChunked(table: string, rows: any[], onConflict: string): Promise<number> {
  const sb = supabase();
  if (!sb || rows.length === 0) return 0;
  let n = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    // ⚠️ RETRY PER CHUNK, NOT PER TABLE. Re-sending the whole table because its
    // last chunk was interrupted re-uploads everything already accepted; the
    // upsert makes that harmless but not free, and on 200 cranks it is the
    // difference between one retried request and all of them.
    const { error } = await withRetry(() => sb.from(table).upsert(slice, { onConflict }));
    if (error) throw new Error(`${table}: ${error.message}`);
    n += slice.length;
  }
  return n;
}

/**
 * One waveform, fetched on demand from the mirror.
 *
 * ⚠️ pullEverything RESTORES THE 60 NEWEST TRACES PER DEVICE, AND THAT IS NOT
 * THE SAME AS "ALL OF THEM". A phone that has synced holds every crank SUMMARY
 * but only the most recent traces, so opening the 61st showed "this event was
 * recorded before the app connected, so only its summary was stored" - which is
 * a sentence about a trace that does not exist anywhere, printed over one
 * sitting in Postgres. Bulk-restoring every trace instead is the wrong trade:
 * they are the bulkiest thing here and most are never opened.
 *
 * Returns null for genuinely absent, so the caller can still fall back to the
 * monitor over BLE.
 */
export async function fetchCloudWaveform(
  deviceId: string,
  seq: number,
): Promise<{ tMs: number; volts: number; amps: number }[] | null> {
  const sb = supabase();
  if (!sb) return null;
  try {
    const { data, error } = await sb
      .from('waveforms').select('points')
      .eq('device_id', deviceId).eq('seq', seq)
      .maybeSingle();
    if (error || !data?.points) return null;
    return (data.points as [number, number, number][])
      .map(([tMs, volts, amps]) => ({ tMs, volts, amps }));
  } catch {
    return null; // offline is not an error here; the monitor is the next stop
  }
}

/**
 * Restore from the mirror.
 *
 * ⚠️ THIS USED TO PULL VEHICLE NAMES AND NOTHING ELSE, which meant the cloud
 * copy could not actually restore anything. Sign in on a new phone and you got
 * a list of cars with no battery records, no monitor pairings, no crank
 * history, no waveforms and no resting readings — the entire point of storing
 * it. Everything was uploaded and only the labels came back.
 *
 * ⚠️ LOCAL ALWAYS WINS ON A CONFLICT. Every write here is insert-if-absent, and
 * that is the authority model this app is built on: the phone took the reading
 * and knows more about it than the mirror does. A pull that overwrote could
 * roll back a measurement recorded while offline, which is precisely the case
 * offline-first exists to protect.
 */
async function pullEverything(sb: any, localVehicleIds: string[]): Promise<{ vehicles: number; cranks: number; waveforms: number; ocv: number }> {
  const out = { vehicles: 0, cranks: 0, waveforms: 0, ocv: 0 };
  const known = new Set(localVehicleIds);
  // Anything deleted here but not yet accepted by the cloud must not come back
  // in the meantime - the push above may have failed, or been offline.
  for (const vid of await DB.pendingTombstones()) known.add(vid);

  const { data: remoteV, error: vErr } = await sb
    .from('vehicles')
    .select('id,name,make,model,year,vin,plate,color,created_at,updated_at')
    .is('deleted_at', null);
  if (vErr) throw new Error(`pull vehicles: ${vErr.message}`);

  for (const r of remoteV ?? []) {
    if (!known.has(r.id)) {
      await DB.createVehicle({
        id: r.id, name: r.name, make: r.make, model: r.model, year: r.year,
        vin: r.vin, plate: r.plate, color: r.color,
      });
      // Restored as archived if that is how it left, rather than reappearing
      // in the fleet on every new device.
      if (r.archived_at) await DB.archiveVehicle(r.id);
      out.vehicles++;
      continue;
    }
    // ⚠️ AN EDIT IS NOT A MEASUREMENT, AND THE TWO NEED OPPOSITE RULES.
    // "Local always wins" is right for readings - they are append-only and the
    // phone that took one knows more than the mirror - but applying it to
    // metadata meant a row edited anywhere was frozen everywhere else: rename a
    // vehicle on one phone and the other kept the old name for ever, with no
    // way to tell they had diverged. Editable fields are last-write-wins on
    // updated_at, which both clients already bump on every write.
    const local = await DB.getVehicle(r.id);
    if (local && (r.updated_at ?? 0) > (local.updated_at ?? 0)) {
      await DB.updateVehicle(r.id, {
        name: r.name, make: r.make, model: r.model, year: r.year,
        vin: r.vin, plate: r.plate, color: r.color,
      });
      // Archive state travels with the edit, both directions.
      if (r.archived_at && !local.archived_at) await DB.archiveVehicle(r.id);
      else if (!r.archived_at && local.archived_at) await DB.unarchiveVehicle(r.id);
      out.vehicles++;
    }
  }

  // Batteries, so a restored vehicle has a nameplate and - critically - its
  // baseline_resistance. Without that the health of every restored vehicle
  // falls back to the rated-CCA basis and reads differently from the phone it
  // came off.
  const { data: remoteB } = await sb.from('batteries').select('*');
  for (const b of remoteB ?? []) {
    // ⚠️ MATCHED BY BATTERY ID, NOT "does this vehicle have a battery". The old
    // test skipped the row whenever the vehicle had ANY current battery, which
    // silently did two wrong things: an edited battery never updated, and every
    // RETIRED battery in the history was dropped - so a replacement's
    // predecessor, and the health record belonging to it, never reached a
    // second phone at all.
    const localHistory = await DB.batteryHistory(b.vehicle_id);
    const existing = localHistory.find((x) => x.id === b.id);
    if (existing) {
      if ((b.updated_at ?? 0) > (existing.updated_at ?? 0)) {
        await DB.updateBattery(b.id, {
          chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah,
          reserve_capacity_min: b.reserve_capacity_min, group_size: b.group_size,
          brand: b.brand, part_number: b.part_number, barcode_raw: b.barcode_raw,
          date_code: b.date_code, manufactured_at: b.manufactured_at,
          installed_at: b.installed_at, removed_at: b.removed_at,
          baseline_resistance: b.baseline_resistance, baseline_source: b.baseline_source,
          notes: b.notes,
        });
      }
      continue;
    }
    await DB.createBattery({
      id: b.id, vehicle_id: b.vehicle_id, device_id: b.device_id, chemistry: b.chemistry,
      rated_cca: b.rated_cca, rated_ah: b.rated_ah, reserve_capacity_min: b.reserve_capacity_min,
      group_size: b.group_size, brand: b.brand, part_number: b.part_number,
      barcode_raw: b.barcode_raw, date_code: b.date_code, manufactured_at: b.manufactured_at,
      installed_at: b.installed_at, removed_at: b.removed_at,
      baseline_resistance: b.baseline_resistance, baseline_source: b.baseline_source,
      notes: b.notes,
    });
  }

  const { data: remoteD } = await sb.from('devices').select('*');
  const localDevices = new Map((await DB.listDevices()).map((d) => [d.device_id, d]));
  for (const d of remoteD ?? []) {
    // ⚠️ peripheral_id IS NOT RESTORED. It is a CoreBluetooth identifier that
    // iOS scopes per install - the same monitor has a different one on another
    // phone - so copying it across would make the app try to reconnect to a
    // peripheral that does not exist here and report the monitor as missing.
    // The user re-pairs once; everything else about the device is restored.
    // ⚠️ LAST-WRITE-WINS, WHICH DEVICES WERE THE ONLY TABLE NOT DOING.
    // Vehicles and batteries both compare updated_at before overwriting; this
    // loop overwrote unconditionally, and upsertDevice COALESCEs, so any
    // non-null cloud value always won.
    //
    // The visible symptom was a firmware version that would not move. Reflash
    // the board to 0.7.0, connect, and the connect path writes 0.7.0 locally -
    // then the next cloud pull, two minutes later, puts the stale 0.4.0 back.
    // Live diagnostics reads the characteristic directly and said 0.7.0 while
    // every stored view said 0.4.0, which reads as the app being wrong about
    // hardware it is looking straight at.
    //
    // last_seen_at is the freshness marker: the row written by whichever phone
    // saw the device most recently is the one that knows what firmware it runs.
    const localD = localDevices.get(d.device_id);
    if (remoteDeviceIsFresher(d, localD)) {
      await DB.upsertDevice({
        device_id: d.device_id, vehicle_id: d.vehicle_id, label: d.label,
        firmware: d.firmware, hardware: d.hardware, transport: d.transport,
        last_seen_at: d.last_seen_at,
        clock_epoch_s: d.clock_epoch_s, clock_uptime_ms: d.clock_uptime_ms,
        free_heap: d.free_heap, last_error_code: d.last_error_code,
      });
    } else if (localD) {
      // Our copy is newer, so the observations stay. Only adopt the pairing
      // facts a restore exists for - a vehicle assignment or a label made on
      // another phone. Those are decisions, not observations of the device,
      // and they cannot go stale the way a firmware version does.
      await DB.upsertDevice({
        device_id: d.device_id,
        vehicle_id: localD.vehicle_id ?? d.vehicle_id,
        label: localD.label ?? d.label,
        transport: localD.transport,
        last_seen_at: localD.last_seen_at,
      });
    }

    // ⚠️ NO `gt(seq, localMax)` ON A RESTORE. Using the local maximum as a
    // watermark assumes local and remote are prefixes of each other, and on the
    // case this exists for they are not: a monitor synced to the cloud BEFORE
    // the user signed in on a second phone leaves that phone holding recent
    // cranks and none of the history, so a "newer than my newest" query returns
    // nothing and the entire archive is skipped in silence. insertCranks is
    // INSERT OR IGNORE, so pulling the lot is free and idempotent.
    // ⚠️ THIS ONE SAT EXACTLY ON THE CAP. `.limit(1000)` against max_rows=1000
    // looks deliberate and is indistinguishable from the truncation - the 1001st
    // crank would simply never restore, with nothing to say so.
    const remoteC = await selectPaged((from, to) => sb
      .from('crank_events').select('*')
      .eq('device_id', d.device_id)
      .order('seq', { ascending: true }).range(from, to));
    if (remoteC?.length) {
      // ⚠️ THE CLOUD ROW'S OWN battery_id, NOT whatever battery is current.
      // Passing null for the batch and then adopting orphans re-attributed
      // every restored crank to today's battery - so a replacement inherits the
      // worn battery's history and its baseline, and the old battery's record
      // disappears. Grouped by battery so each keeps the one it was taken on.
      const byBattery = new Map<string | null, any[]>();
      for (const c of remoteC) {
        const k = c.battery_id ?? null;
        (byBattery.get(k) ?? byBattery.set(k, []).get(k)!).push(c);
      }
      for (const [batteryId, group] of byBattery) {
      out.cranks += await DB.insertCranks(d.device_id, batteryId, group.map((c: any) => ({
        seq: c.seq, uptimeMs: c.uptime_ms, epochS: c.epoch_s,
        vRest: c.v_rest, vMin: c.v_min, iPeak: c.i_peak,
        durationMs: c.duration_ms, rInt: c.r_int, ccaEst: c.cca_est,
        tempC: c.temp_c, sampleCount: c.sample_count, flags: c.flags,
        bucketMs: c.bucket_ms ?? null, prePoints: c.pre_points ?? 0,
        vMax: c.v_max ?? null, iMax: c.i_max ?? null, iAtVmin: c.i_at_vmin ?? null,
        tVminMs: c.t_vmin_ms ?? null, tIpeakMs: c.t_ipeak_ms ?? null,
        tRecoverMs: c.t_recover_ms ?? null, tCatchMs: c.t_catch_ms ?? null,
      })));
      }
      // Only rows the cloud itself had no battery for are adopted - those are
      // genuinely unassigned, the same state a pre-commissioning local download
      // leaves behind.
      if (d.vehicle_id) {
        const bat = await DB.currentBattery(d.vehicle_id);
        if (bat) await DB.adoptOrphanCranks(d.device_id, bat.id);
      }
    }

    // Waveforms for cranks we hold but have no trace for. This is the data that
    // cannot be re-collected, so it is restored even though it is the bulkiest.
    const { data: remoteW } = await sb
      .from('waveforms').select('seq,points').eq('device_id', d.device_id)
      .order('seq', { ascending: false }).limit(60);
    for (const w of remoteW ?? []) {
      if (await DB.getWaveform(d.device_id, w.seq)) continue;
      const pts = (w.points as [number, number, number][])
        .map(([tMs, volts, amps]) => ({ tMs, volts, amps }));
      await DB.saveWaveform(d.device_id, w.seq, pts);
      out.waveforms++;
    }

    // ⚠️ ROLLUPS AND SAMPLES ARE RESTORED TOO. They were pushed on every sync
    // and pulled by nothing, so a second phone - or a reinstall - came back
    // with cranks and no history behind them: the voltage trend empty, the
    // 30-day log gone, and no way to tell that anything was missing. Rollups
    // first because they are what the long-range chart reads; the raw window
    // is bounded the same 30 days the push applies.
    const remoteR = await selectPaged((from, to) => sb
      .from('sample_rollups').select('*').eq('device_id', d.device_id)
      .order('hour_s', { ascending: true }).range(from, to));
    if (remoteR?.length) {
      // Carry n and the current envelope back too - the pull dropped all three,
      // so a restored phone got rollups that claimed zero samples and had no
      // a_min/a_max even when the mirror held them.
      await DB.insertRollups(d.device_id, remoteR.map((r: any) => ({
        hour_s: r.hour_s, v_min: r.v_min, v_max: r.v_max, v_avg: r.v_avg,
        a_min: r.a_min, a_max: r.a_max, a_avg: r.a_avg,
        temp_avg: r.temp_avg, soc_avg: r.soc_avg, n: r.n,
      })));
    }

    const cutoff = Math.floor(Date.now() / 1000) - 30 * 86400;
    const remoteS = await selectPaged((from, to) => sb
      .from('samples').select('*').eq('device_id', d.device_id)
      .gte('epoch_s', cutoff).order('epoch_s', { ascending: true }).range(from, to));
    if (remoteS?.length) {
      await DB.insertSamples(d.device_id, remoteS.map((r: any) => ({
        epochS: r.epoch_s, volts: r.volts, amps: r.amps, tempC: r.temp_c, soc: r.soc,
      })) as any);
    }

    // (alerts are pulled once, outside this per-device loop)

    // Same reasoning, and listOcv is ORDER BY epoch_s DESC - so index 0 is the
    // NEWEST, and using it as a floor skipped every older reading there was.
    const remoteO = await selectPaged((from, to) => sb
      .from('ocv_readings').select('*').eq('device_id', d.device_id)
      .order('epoch_s', { ascending: true }).range(from, to));
    for (const o of remoteO ?? []) {
      // minGap 0: these are already rate-limited rows from the mirror, and
      // applying the live bound again would silently drop most of the history.
      if (await DB.recordOcv(d.device_id, {
        epochS: o.epoch_s, volts: o.volts, tempC: o.temp_c, soc: o.soc, restedS: o.rested_s,
      }, 0)) out.ocv++;
    }
  }
  // ⚠️ ALERTS WERE PUSHED AND PULLED BY NOTHING. So a warning raised on one
  // phone never appeared on the other, and dismissing one never cleared the
  // other's tab badge - which reads as the dismissal having failed, and is the
  // reason people stop trusting a badge. Outside the per-device loop because an
  // alert can be vehicle-scoped with no device at all.
  // ⚠️ ORDERED NOW, AND PAGED. It was `.select('*').limit(20000)` with no
  // ORDER BY at all, so the 1000-row cap returned an ARBITRARY thousand rows -
  // whichever the planner happened to emit first. A second phone therefore got
  // a random sample of the estimator series and no way to tell it was partial.
  const remoteE = await selectPaged((from, to) => sb
    .from('estimator_state').select('*')
    .order('read_at', { ascending: true }).range(from, to));
  for (const r of remoteE ?? []) {
    // INSERT OR IGNORE keyed on (device_id, read_at): a restore is idempotent
    // and cannot double a sample, which would weight that second twice in any
    // fit made from the series.
    try { await DB.upsertCloudEstimatorState(r as any); } catch { /* one bad row must not abort a restore */ }
  }

  // !! LOCATION IS PULLED PER DEVICE AND BOUNDED. A year of driving is tens of
  // thousands of fixes and the restore is not the place to discover that; the
  // map only ever draws one drive, so the recent window is what a restored
  // phone actually needs. Older fixes stay in the cloud and in the export.
  for (const dev of remoteD ?? []) {
    // DESCENDING, so even a truncated read would have kept the NEWEST fixes -
    // the only one of the five pulls whose ordering was accidentally safe.
    // Paged anyway: a 1000-fix cap is about three hours of driving.
    const remoteL = await selectPaged((from, to) => sb.from('location_points')
      .select('*').eq('device_id', dev.device_id)
      .order('epoch_s', { ascending: false }).range(from, to));
    for (const r of remoteL ?? []) {
      try { await DB.upsertCloudLocation(r as any); } catch { /* one bad fix must not abort a restore */ }
    }
  }

  const { data: remoteA } = await sb.from('alerts').select('*');
  for (const a of remoteA ?? []) {
    try {
      await DB.upsertCloudAlert(a as any);
    } catch { /* one malformed alert must not abort a restore */ }
  }

  return out;
}

export async function syncToCloud(): Promise<SyncResult> {
  const empty: SyncResult['pushed'] = { vehicles: 0, batteries: 0, cranks: 0, rollups: 0, alerts: 0,
                                        waveforms: 0, samples: 0, ocv: 0 };

  if (!isCloudConfigured()) {
    return { pushed: empty, pulled: NOTHING_PULLED, skipped: 'Cloud sync is not configured' };
  }
  const ownerId = await ensureSession();
  if (!ownerId) {
    return { pushed: empty, pulled: NOTHING_PULLED, skipped: 'No cloud session' };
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

  // ⚠️ DELETIONS GO UP BEFORE ANYTHING ELSE, AND BEFORE THE PULL. A vehicle
  // removed on this phone is still in the mirror; pullEverything restores
  // whatever it does not find locally, so a deletion that has not been pushed
  // is silently undone on the very next sync. Marking deleted_at is also what
  // stops a SECOND device resurrecting it.
  const tombstones = await DB.pendingTombstones();
  for (const vid of tombstones) {
    const { error } = await sb.from('vehicles')
      .update({ deleted_at: Math.floor(Date.now() / 1000) }).eq('id', vid);
    // Only forget the tombstone once the cloud has accepted it. A failure here
    // must leave it pending, or the deletion is lost and the vehicle returns.
    if (!error) await DB.clearTombstone(vid);
  }

  /* ------------------------------ push ------------------------------ */

  // ⚠️ listAllVehicles, NOT listVehicles. The active list excludes archived
  // ones, so pushing that would never tell the cloud a vehicle was archived -
  // and the next pull, seeing it still active up there, would un-archive it on
  // this phone. An archive that undoes itself on the next sync is worse than
  // no archive, because the user believes it worked.
  const vehicles = await DB.listAllVehicles();
  const devices = await DB.listDevices();
  const failures: string[] = [];
  let pushedVehicles = 0;

  // ⚠️ THE PER-VEHICLE LOOP BELOW LEARNED THIS LESSON AND THESE TWO NEVER DID.
  // upsertChunked throws, and these are outside every catch in the function -
  // so ONE interrupted request here aborted the entire run before reaching the
  // pull, and the pull is the half that RESTORES. That is not hypothetical: a
  // cancelled URLSession task on the vehicles upsert is why a phone holding
  // three vehicles and two hundred cranks in Postgres kept showing an empty
  // fleet, while the status line underneath said "nothing is lost".
  //
  // A failed push is recorded and the function carries on. Everything after
  // this depends on these rows existing, so the per-vehicle work will mostly
  // fail too - and be caught, one vehicle at a time - but the PULL still runs.
  try {
    pushedVehicles = await upsertChunked('vehicles',
      vehicles.map((v) => ({
        id: v.id, owner_id: ownerId, name: v.name, make: v.make, model: v.model,
        year: v.year, vin: v.vin, plate: v.plate, color: v.color,
        created_at: v.created_at, updated_at: v.updated_at,
        archived_at: v.archived_at ?? null,
      })), 'id');

    // ⚠️ MIRRORED LIKE ANY OTHER MEASUREMENT. The whole point of keeping the
    // raw accumulators is being able to re-derive algorithms from them later,
    // which means they have to survive losing the phone.
    for (const dev of devices) {
      const rows = await DB.estimatorStateForSync(dev.device_id);
      if (!rows.length) continue;
      await upsertChunked('estimator_state',
        // ⚠️ park_open CROSSES A TYPE BOUNDARY AND MUST BE CONVERTED EXPLICITLY.
        // SQLite has no boolean, so it is stored 1/0; the Supabase column is a
        // real `boolean`. Pushing the integer relies on PostgREST coercing a
        // JSON number into a boolean, which Postgres itself refuses
        // (`column is of type boolean but expression is of type integer`). If
        // that coercion is not there, the whole chunk fails - and this table
        // is pushed as a whole-row spread, so it would take the entire
        // estimator series with it rather than one column. Converting here
        // costs nothing and does not depend on being right about PostgREST.
        rows.map((r) => ({
          ...r,
          owner_id: ownerId,
          park_open: r.park_open == null ? null : r.park_open !== 0,
        })), 'owner_id,device_id,read_at');
    }

    await upsertChunked('devices',
      devices.map((d) => ({
        device_id: d.device_id, owner_id: ownerId, vehicle_id: d.vehicle_id,
        label: d.label, firmware: d.firmware, hardware: d.hardware,
        transport: d.transport, last_seen_at: d.last_seen_at,
        clock_epoch_s: d.clock_epoch_s, clock_uptime_ms: d.clock_uptime_ms,
        free_heap: d.free_heap, last_error_code: d.last_error_code,
        created_at: d.created_at,
      })), 'owner_id,device_id');
  } catch (e: any) {
    failures.push(e?.message ?? String(e));
  }

  // !! ROUTES GET THEIR OWN try, AND THE REASON IS THE TABLE'S AGE. It is the
  // newest thing in the schema, so it is the one most likely to be missing from
  // a project whose migrations have not been pushed - and in the block above,
  // one throw skips everything after it. A device that cannot upload its
  // identity because a map table is absent is a battery monitor broken by a
  // convenience feature.
  try {
    for (const dev of devices) {
      const fixes = await DB.locationsForSync(dev.device_id);
      if (!fixes.length) continue;
      await upsertChunked('location_points',
        fixes.map((r) => ({ ...r, owner_id: ownerId })), 'owner_id,device_id,epoch_s');
    }
  } catch (e: any) {
    failures.push(`routes: ${e?.message ?? String(e)}`);
  }

  // ⚠️ THE EVIDENCE FOR THE ONE COMPLAINT WE COULD NOT INVESTIGATE. See the
  // header of 20260929120000_link_events.sql - these were recorded locally and
  // pushed nowhere, so "it keeps disconnecting" could only ever be answered
  // from the reporter's own handset.
  try {
    for (const dev of devices) {
      const events = await DB.linkEventsForSync(dev.device_id);
      if (!events.length) continue;
      await upsertChunked('link_events',
        events.map((r) => ({ ...r, owner_id: ownerId })), 'owner_id,device_id,epoch_s,event');
    }
  } catch (e: any) {
    failures.push(`link events: ${e?.message ?? String(e)}`);
  }

  let pushedBatteries = 0, pushedCranks = 0, pushedRollups = 0;
  let pushedWaveforms = 0, pushedSamples = 0, pushedOcv = 0;

  // ⚠️ ONE VEHICLE'S FAILURE MUST NOT TAKE THE REST OF THE SYNC WITH IT.
  // upsertChunked throws on any PostgREST error and there was no catch inside
  // this loop, so a single rejected row - one bad value, one constraint, one
  // 400 - aborted the whole run: every later vehicle was skipped and the PULL
  // never executed at all. The network poll then retried the identical failing
  // row every 60 seconds for ever, and nothing else ever synced again. A
  // per-vehicle catch means the rest still makes progress and the failure is
  // reported once rather than compounding.
  for (const v of vehicles) {
    try {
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
    // ⚠️ NOT `cranks` - THAT IS ONLY THE ONES PAST THE WATERMARK, AND A
    // WAVEFORM IS ALWAYS FETCHED LATER THAN ITS SUMMARY. The crank mark
    // advances the moment the summaries upload; waveforms are deliberately not
    // pulled during a device sync, they are fetched on demand when the user
    // opens an event or taps "Get graph". By then the mark is long past that
    // seq, so the trace - the one artefact this codebase repeatedly calls
    // irreplaceable - was never mirrored at all. Ask the database which
    // waveforms exist locally instead, and let the upsert skip the ones the
    // cloud already has.
    const localWaves = await DB.waveformSeqs(device.device_id);
    const waveRows: any[] = [];
    for (const c of await DB.listCranksForSyncSince(device.device_id, 0, 1000)) {
      if (!localWaves.has(c.seq)) continue;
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
    // ⚠️ RECORDED SO THE PRUNE CANNOT OUTRUN THE UPLOAD. rollupAndPrune deletes
    // raw samples after a fortnight whether or not they ever reached the
    // mirror, so a phone offline for two weeks lost full-resolution data
    // permanently - from the phone AND the cloud, since the cloud never had it.
    // Only the hourly rollup survived. This is not a watermark for skipping
    // work on the push (the window is re-sent every time and the upsert makes
    // that free); it exists purely to tell the pruner what is safe to drop.
    if (samples.length) {
      await DB.setSyncWatermark('samples', device.device_id,
        samples.reduce((m, sm) => Math.max(m, sm.epoch_s), 0));
    }

    // Rollups stay: they are what the long-range charts read.
    const rollMark = await DB.syncWatermark('rollups', device.device_id);
    const rollups = await DB.listRollups(device.device_id, rollMark);
    pushedRollups += await upsertChunked('sample_rollups',
      rollups.map((r) => ({
        owner_id: ownerId, device_id: device.device_id, hour_s: r.hour_s,
        v_min: r.v_min, v_max: r.v_max, v_avg: r.v_avg,
        a_min: r.a_min, a_max: r.a_max, a_avg: r.a_avg,
        // ⚠️ n IS THE SAMPLE COUNT AND `1` WOULD BE A LIE - every mirrored
        // rollup would claim it summarised a single reading, so anything that
        // weights by n (a fleet average, a re-aggregation into daily buckets)
        // treats an hour of data as one sample.
        //
        // The previous fix sent null instead, on the reasoning that "not
        // recorded" is at least true. It is - but the column is `n int NOT
        // NULL`, so Postgres refused EVERY rollup and the mirror got nothing:
        // "null value in column \"n\" ... violates not-null constraint",
        // surfaced to the user as "2 item(s) did not sync".
        //
        // Neither was necessary. The local column is NOT NULL too and has held
        // the real count all along; listRollups just never selected it.
        temp_avg: r.temp_avg, soc_avg: r.soc_avg, n: r.n,
      })), 'owner_id,device_id,hour_s');
    if (rollups.length) {
      // Minus one hour: the newest rollup bucket is still being filled, so
      // excluding it on the next run would freeze it at its partial value.
      await DB.setSyncWatermark('rollups', device.device_id,
        Math.max(0, rollups.reduce((m, r) => Math.max(m, r.hour_s), rollMark) - 3600));
    }

    // ⚠️ THE OCV WATERMARK WAS WRITTEN AND NEVER READ, so the full history went
    // up on every sync while the mark quietly accumulated - and worse, it was
    // written under whichever device the loop was on rather than the one the
    // readings belong to. Removed rather than wired up: OCV rows are sparse by
    // construction, a handful a week, so re-upserting them is cheap and a
    // watermark here buys nothing but a way to be wrong.
    } catch (e: any) {
      failures.push(`${v.name}: ${e?.message ?? String(e)}`);
    }
  }

  // Same exposure as the vehicles push above: outside every catch, and ahead
  // of the pull.
  let pushedAlerts = 0;
  try {
    const alerts = await DB.listAlerts(true);
    pushedAlerts = await upsertChunked('alerts',
      alerts.map((a) => ({
        id: a.id, owner_id: ownerId, vehicle_id: a.vehicle_id, device_id: a.device_id,
        kind: a.kind, severity: a.severity, title: a.title, body: a.body,
        created_at: a.created_at, acknowledged_at: a.acknowledged_at,
        snoozed_until: a.snoozed_until, notified_at: a.notified_at,
        resolved_at: a.resolved_at ?? null,
      })), 'id');
  } catch (e: any) {
    failures.push(e?.message ?? String(e));
  }

  /* ------------------------------ pull ------------------------------ */
  // Runs even when a vehicle failed above - a push problem must not also
  // prevent a restore, which is the half the user notices.
  let pulled = NOTHING_PULLED;
  try {
    pulled = await pullEverything(sb, vehicles.map((v) => v.id));
  } catch (e: any) {
    // Symmetrical with the push: a failed restore is reported, not thrown, so
    // whatever DID upload is still recorded and the watermarks stay honest.
    failures.push(`restore: ${e?.message ?? String(e)}`);
  }

  /* ---- tell the device what actually reached the cloud ------------------ *
   * ⚠️ ONLY WHEN THE PUSH ACTUALLY SUCCEEDED. This is the phone vouching for a
   * hop the device cannot see, and it is what lets the device treat a stored
   * waveform as recoverable. Sending it after a failed or partial push would
   * be telling the board its data is safe when it is not - the one lie in this
   * system that costs a measurement.
   *
   * ⚠️ AND ONLY UP TO THE HIGHEST seq WHOSE WAVEFORM IS IN THE MIRROR, not the
   * highest crank. A crank summary syncs long before its 32 KB waveform does,
   * so a watermark taken from crank_events would declare waveforms durable
   * that had never left the phone.
   */
  if (!failures.length) {
    try { await reportDurableToDevice(); } catch { /* best effort; the device just stays cautious */ }
  }

  return {
    pushed: {
      vehicles: pushedVehicles, batteries: pushedBatteries,
      cranks: pushedCranks, rollups: pushedRollups, alerts: pushedAlerts,
      waveforms: pushedWaveforms, samples: pushedSamples, ocv: pushedOcv,
    },
    pulled,
    // Reported rather than thrown: the rest of the sync succeeded, and the
    // caller shows this as a status line instead of an interruption.
    // ⚠️ A DROPPED CONNECTION IS NOT A DEFECT AND MUST NOT READ LIKE ONE. The
    // raw text of the failure that prompted this was a Swift stack trace -
    // "fetch failed: UnexpectedException: cancelled (at
    // ExpoModulesCore/Promise.swift:56)" - shown in orange directly above a
    // line reading "nothing is lost". Both were true and together they were
    // alarming nonsense. Transport failures get the sentence that describes
    // what actually happened; a real rejection still shows its own message,
    // because that one someone has to act on.
    skipped: failures.length
      ? (failures.every((f) => isTransportFailure(f))
          ? 'Could not reach the server — will retry automatically.'
          : `${failures.length} item(s) did not sync: ${failures.find((f) => !isTransportFailure(f)) ?? failures[0]}`)
      : undefined,
  };
}


/**
 * Tell the connected monitor how far its data has genuinely got.
 *
 * Deliberately separate from the push itself so it can be a no-op whenever
 * anything is uncertain: no device connected, an older firmware, a partial
 * sync. A device that is never told simply keeps treating every waveform as
 * irreplaceable, which is the safe direction.
 */
async function reportDurableToDevice(): Promise<void> {
  const { transport, activeDeviceId } = useApp.getState();
  if (!transport || !activeDeviceId) return;

  const sb = supabase();
  if (!sb) return;

  // The highest seq whose WAVEFORM the mirror holds. Summaries run ahead of
  // waveforms, so this is the only honest number.
  const { data, error } = await sb
    .from('waveforms').select('seq')
    .eq('device_id', activeDeviceId)
    .order('seq', { ascending: false }).limit(1);
  if (error || !data?.length) return;

  const durable = Number(data[0].seq);
  if (!Number.isFinite(durable) || durable <= 0) return;

  const arg = new Uint8Array(4);
  new DataView(arg.buffer).setUint32(0, durable >>> 0, true);
  await transport.sendCommand(Command.SetDurableSeq, arg);
}
