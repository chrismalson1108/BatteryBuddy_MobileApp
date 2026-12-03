/**
 * Local ⇄ cloud sync.
 *
 * Direction of authority: the PHONE is the source of truth. It holds everything
 * the device ever reported; the cloud is a mirror that exists so a second phone
 * can restore the same rows, and so an engineer can analyse a vehicle's history
 * without the handset. So push is the primary path, and pull only fills in
 * what this phone has never seen.
 *
 * ⚠️ NOTHING RUNS AGAINST THE MIRROR BUT THIS APP. An earlier version of this
 * header said the cloud also existed so "a server-side notifier" could see the
 * rows. No such thing has ever been built: alerts are raised, resolved and
 * (not yet) delivered on the phone - markAlertNotified says the same - and no
 * edge function, trigger or cron reads these tables. A header that promises a
 * component is how a feature nobody built gets relied on (appB:DOC-ARCH).
 *
 * Every write is an idempotent upsert on a natural key — (device_id, seq) for
 * crank events, (device_id, hour_s) for rollups. Re-running a sync can
 * therefore never double-count anything, which matters because a sync that is
 * interrupted halfway is the normal case, not the exception.
 *
 * ⚠️ EVERY ROW MAPPER BELOW IS AN EXPLICIT COLUMN LIST, AND ROWS GO UP ONE KEY
 * SET PER REQUEST. postgrest-js declares a bulk upsert's column list as the
 * union of every row's keys, writes NULL into a column a row lacks - over an
 * existing value, on a merge - and refuses the whole request when any column
 * is unknown to the schema. A `...row` spread therefore (a) shipped every
 * LOCAL-ONLY column (estimator_state.flags) and would have had the live
 * project refuse the series, and (b) let a 0.28 board's capacity_ah ride in
 * the same request as a 0.25 board's rows, NULLing nothing today and a real
 * value tomorrow. The mappers name their columns, put a column the schema may
 * not have yet in the row ONLY when it has a value, and upsertChunked sends
 * each distinct key set as its own request; a refused group stays on the
 * phone and is retried next run, never marked done (lead amendment B03).
 *
 * The mappers are exported and tested as values (syncRows.test.ts); their
 * placement - each immediately after the one push that uses it - is what lets
 * cloudSchemaDrift.test.ts read the column list off disk and hold it against
 * the migrations.
 */

import { SKIP_NOT_CONFIGURED, SKIP_NO_SESSION } from './cloudSkip';
import { attributedLocations, resolveRouteHolds } from './routeHolds';
import * as DB from '../db';
import { ensureSession, isCloudConfigured, supabase } from './supabase';
import { isDeviceId, isTransportFailure, isAuthExpiredFailure, isMissingRelation, remoteDeviceIsFresher } from '../domain/transport';
// Imported lazily inside the function would be cleaner, but sync.ts is not a
// React module and the store has no import cycle back to it.
import { useApp } from '../state/store';
import { Command, measuredRInt, type CrankEvent, type WaveformPoint } from '../device/contract';
import { selectKeysetDesc, selectPaged } from './paged';
import {
  SAMPLE_PUSH_OVERLAP_S, LOCATION_PUSH_OVERLAP_S, ESTIMATOR_PUSH_OVERLAP_S, LINK_PUSH_OVERLAP_S, pushSince,
  PULL_SYNCED_AT_MARGIN_S, PULL_ESTIMATOR_MARGIN_S, PULL_LOCATION_MARGIN_S, SAMPLE_PULL_FLOOR_S,
  WAVEFORM_PULL_PER_RUN, pullSince, SAMPLE_RETENTION_S, SAMPLE_WINDOW_SCOPE, LOCATION_PULL_FLOOR_S, SAMPLE_PUSH_FLOOR_S,
  LEGACY_SAMPLE_PULL_FLOOR_S,
} from '../domain/syncWindows';
import { hourFloor } from '../domain/plausibility';
import { JS_BUILD } from '../version';
import type { DqAnnotation } from '../domain/dataQuality';
import { runDetectors, seedKnownAnnotations } from './dq';
import { forgetPreCrankAnchorsFrom } from './crankAnchors';
import { forgetLogVerdictsFrom } from './tempHealth';
import { logEvent } from './eventLog';

export { isTransportFailure, isMissingRelation };

export interface SyncResult {
  pushed: { vehicles: number; batteries: number; cranks: number; rollups: number; alerts: number;
            waveforms: number; samples: number; ocv: number };
  /**
   * What the pull wrote. `readings`: new samples and estimator rows (the other phone's log; S1 repaints on them).
   * `quality` (E35): the rows every figure is judged by - data-quality annotations (a retraction or an edit made
   * elsewhere, or a row the detectors wrote after the pull), temperature references and calibration snapshots.
   */
  pulled: { vehicles: number; cranks: number; waveforms: number; ocv: number; readings: number; quality: number };
  skipped?: string;
}

type Row = Record<string, any>;

const CHUNK = 500;
/**
 * Byte budget for one request body. Row-count chunking alone does not bound a
 * request: 500 waveforms at ~107 KB each is 50 MB in one POST, which is a
 * statement timeout on the server and a cancelled URLSession task on the
 * phone. Two megabytes is well inside both and still a handful of requests
 * for a day of samples.
 */
const DEFAULT_MAX_BYTES = 2_000_000;
const WAVEFORM_MAX_BYTES = 1_000_000;
const NOTHING_PULLED = { vehicles: 0, cranks: 0, waveforms: 0, ocv: 0, readings: 0, quality: 0 };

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

/**
 * Rows grouped by their key SET (order of keys is not part of it), first-seen
 * order within a group. One group is one PostgREST column list - see the header.
 */
export function partitionByKeys<T extends Row>(rows: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = Object.keys(r).sort().join(',');
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  }
  return [...groups.values()];
}

/**
 * Consecutive slices of at most `maxRows` rows AND at most `maxBytes` of
 * serialized JSON. A single row over the byte cap travels alone - it cannot
 * be split, and refusing it would silently keep that trace off the mirror.
 */
export function chunkRows<T extends Row>(rows: T[], maxRows = CHUNK, maxBytes = DEFAULT_MAX_BYTES): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let bytes = 0;
  for (const r of rows) {
    const b = JSON.stringify(r).length;
    if (cur.length && (cur.length >= maxRows || bytes + b > maxBytes)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(r);
    bytes += b;
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * Upsert `rows` into `table`, one key set per request, each request bounded
 * by rows and bytes. Returns rows SENT - not rows changed; an upsert of an
 * unchanged row is still a row the server updated.
 */
/**
 * ⚠️ ONLY WHAT CHANGED GOES UP AGAIN (Chris, 2026-10-22). Every sync on either phone re-upserted every
 * vehicle, battery and alert (about 117 rows), unchanged. Postgres writes a new row version for each, so
 * Realtime told both phones about 117 changes per sync: the other phone pulled, re-upserted its own 117,
 * and the two kept waking each other (and each heard its own echo). A row goes up when it differs from
 * what this app last sent for that owner; the first sync after a launch still sends everything once.
 */
const lastPushedRow = new Map<string, string>();
/** `pick(rows)` keeps the rows that differ from what was last sent; `commit()` after the upsert succeeded. */
function changedRows(table: string, ownerId: string): { pick: <R extends { id: string }>(rows: R[]) => R[]; commit: () => void } {
  let fresh: { id: string }[] = [];
  const keyOf = (r: { id: string }) => `${ownerId}:${table}:${r.id}`;
  return {
    pick: (rows) => { fresh = rows.filter((r) => lastPushedRow.get(keyOf(r)) !== JSON.stringify(r)); return fresh as typeof rows; },
    commit: () => { for (const r of fresh) lastPushedRow.set(keyOf(r), JSON.stringify(r)); },
  };
}
/** For tests, and an owner change: forget what was last sent. */
export function forgetPushedRows(): void { lastPushedRow.clear(); }

export async function upsertChunked(
  table: string, rows: Row[], onConflict: string, opts: { maxBytes?: number } = {},
): Promise<number> {
  const sb = supabase();
  if (!sb || rows.length === 0) return 0;
  let n = 0;
  for (const group of partitionByKeys(rows)) {
    for (const slice of chunkRows(group, CHUNK, opts.maxBytes ?? DEFAULT_MAX_BYTES)) {
      // ⚠️ RETRY PER CHUNK, NOT PER TABLE. Re-sending the whole table because its
      // last chunk was interrupted re-uploads everything already accepted; the
      // upsert makes that harmless but not free, and on 200 cranks it is the
      // difference between one retried request and all of them.
      const { error } = await withRetry(() => sb.from(table).upsert(slice, { onConflict }));
      // ⚠️ THROW, SO THE CALLER'S WATERMARK STAYS WHERE IT WAS. A group that is
      // refused - typically new columns the project's migrations do not have
      // yet - leaves every row of this call unpushed for the next run. The
      // groups already accepted are re-sent then too, which an upsert makes
      // free; marking a partial call done would skip the refused rows for ever.
      if (error) throw new Error(`${table}: ${error.message}`);
      n += slice.length;
    }
  }
  return n;
}

/**
 * The non-null entries of `o`. A key that is ABSENT from a row is a column the
 * upsert does not touch, so the mirror keeps whatever another phone wrote
 * there; a key present with null erases it. Used for columns the board may not
 * report (health from an older firmware) and for columns the cloud schema may
 * not have yet (the 0.28 estimator fields, link_events' reset evidence) - the
 * two cases where "unknown" must travel as "unsaid".
 */
function known<T extends Row>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] != null) out[k] = o[k];
  return out;
}

/* ------------------------------------------------------------------------ *
 * The accuracy-batch cloud schema (supabase/migrations/20261021000000).
 *
 * ⚠️ THE APP SHIPS BEFORE ANY PHONE CAN BE SURE THE MIGRATION IS APPLIED, AND
 * MUST KEEP SYNCING EITHER WAY. Chris pushes the migration at release, before
 * the OTA (plan section 11) - but a db push that failed, or a phone on a
 * project behind it, would otherwise have every estimator, crank, OCV and
 * calibration row refused for the new columns, every sync reporting a
 * failure, and reportDurableToDevice never running (it needs a clean sync),
 * so the board keeps treating every stored trace as irreplaceable.
 *
 * So each sync asks once whether data_annotations exists:
 *  - present: the new columns and the two new tables travel; the answer is
 *    remembered (state 2) and never asked again for this owner;
 *  - absent, or no answer (offline): today's column lists exactly, no request
 *    to either new table, and state 1 records that rows went up without the
 *    new columns.
 * The first time the schema is found after state 1, the estimator,
 * calibration and crank push marks are reset once, so the rows that went up
 * without their new columns are sent again with them (an upsert: harmless).
 * ------------------------------------------------------------------------ */

export const ACCURACY_SCHEMA_SCOPE = 'cloud_schema:accuracy';
const SCHEMA_PUSHED_WITHOUT = 1;
const SCHEMA_CONFIRMED = 2;

// isMissingRelation ("this table does not exist here") lives in
// domain/transport.ts and is re-exported above, unchanged.

/** 'present' | 'absent' | 'unknown' (a transport failure, or any other refusal). */
export async function probeAccuracySchema(sb: any): Promise<'present' | 'absent' | 'unknown'> {
  try {
    const { error } = await sb.from('data_annotations').select('id').limit(1);
    if (!error) return 'present';
    return isMissingRelation(error) ? 'absent' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Whether this sync may send the accuracy-batch columns and tables. See the block above. */
async function accuracySchemaPresent(sb: any, deviceIds: string[]): Promise<boolean> {
  const state = await DB.syncWatermark(ACCURACY_SCHEMA_SCOPE, '');
  if (state >= SCHEMA_CONFIRMED) return true;
  if ((await probeAccuracySchema(sb)) === 'present') {
    if (state === SCHEMA_PUSHED_WITHOUT) {
      for (const id of deviceIds) {
        for (const scope of ['estimator', 'calibration', 'cranks']) await DB.setSyncWatermark(scope, id, 0);
      }
    }
    await DB.setSyncWatermark(ACCURACY_SCHEMA_SCOPE, '', SCHEMA_CONFIRMED);
    return true;
  }
  await DB.setSyncWatermark(ACCURACY_SCHEMA_SCOPE, '', SCHEMA_PUSHED_WITHOUT);
  return false;
}

/* ------------------------------------------------------------------------ *
 * ⚠️ THE E45 VISIBILITY COLUMNS (migration 20261124142515_e45_visibility.sql)
 * FOLLOW THE SAME RULE AS THE ACCURACY BATCH ABOVE, WITH THEIR OWN PROBE.
 * device_calibration.temp_trim_c (the `cal temp` trim, firmware 0.47.0 Status
 * byte 5) and devices.largest_free_block / min_free_heap (bytes 8-15) are sent
 * only once a probe has seen device_calibration.temp_trim_c in the project.
 * Until then the payloads are exactly what they were, so an app published
 * before the migration is pushed keeps syncing everything else, and the first
 * sync that finds the column resets the calibration push marks once so the
 * snapshots that went up without the trim are sent again with it.
 * ------------------------------------------------------------------------ */

export const VISIBILITY_SCHEMA_SCOPE = 'cloud_schema:e45_visibility';

/** A PostgREST / Postgres "no such column" refusal (42703, PGRST204, or the message). */
export function isMissingColumn(e: { message?: string | null; code?: string | null } | null | undefined): boolean {
  if (!e) return false;
  return e.code === '42703' || e.code === 'PGRST204'
    || /column .* does not exist|could not find the .* column/i.test(e.message ?? '');
}

/** 'present' | 'absent' | 'unknown' (a transport failure, or any other refusal). */
export async function probeVisibilitySchema(sb: any): Promise<'present' | 'absent' | 'unknown'> {
  try {
    const { error } = await sb.from('device_calibration').select('temp_trim_c').limit(1);
    if (!error) return 'present';
    return isMissingColumn(error) || isMissingRelation(error) ? 'absent' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Whether this sync may send the E45 visibility columns. See the block above. */
export async function visibilitySchemaPresent(sb: any, deviceIds: string[]): Promise<boolean> {
  const state = await DB.syncWatermark(VISIBILITY_SCHEMA_SCOPE, '');
  if (state >= SCHEMA_CONFIRMED) return true;
  if ((await probeVisibilitySchema(sb)) === 'present') {
    if (state === SCHEMA_PUSHED_WITHOUT) {
      for (const id of deviceIds) await DB.setSyncWatermark('calibration', id, 0);
    }
    await DB.setSyncWatermark(VISIBILITY_SCHEMA_SCOPE, '', SCHEMA_CONFIRMED);
    return true;
  }
  await DB.setSyncWatermark(VISIBILITY_SCHEMA_SCOPE, '', SCHEMA_PUSHED_WITHOUT);
  return false;
}

/** The known faults are written before the first annotation push; a failure there is not a sync failure. */
async function seedKnownAnnotationsQuietly(): Promise<void> {
  try { await seedKnownAnnotations(); } catch { /* retried by the next run's detectors */ }
}

/** Re-sent each run: an annotation changed within the hour may share a second with the mark. */
export const ANNOTATION_PUSH_OVERLAP_S = 3600;

/**
 * The devices whose data may leave the phone: a real 12-hex id over a real
 * transport. A simulated board's rows are demo data and must never reach a
 * mirror that holds measurements (appB:DB-SIM; 200 of the 220 cloud cranks
 * were the simulator's before this). A 4-hex row is the advert suffix the
 * connect screen once stored as a device id - a ghost with no board behind it.
 */
export function pushableDevices<T extends { device_id: string; transport: string }>(devs: T[]): T[] {
  return devs.filter((d) => d.transport !== 'sim' && isDeviceId(d.device_id));
}

/**
 * One waveform, fetched on demand from the mirror.
 *
 * ⚠️ pullEverything RESTORES ONLY THE NEWEST MISSING TRACES PER RUN, AND THAT
 * IS NOT THE SAME AS "ALL OF THEM". A phone that has synced holds every crank
 * SUMMARY but, until enough runs have passed, only the most recent traces, so
 * opening an older one showed "this event was recorded before the app
 * connected, so only its summary was stored" - which is a sentence about a
 * trace that does not exist anywhere, printed over one sitting in Postgres.
 * Bulk-restoring every trace in one sync is the wrong trade: they are the
 * bulkiest thing here and most are never opened.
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
 * The v22 rating columns of a mirrored battery, only when the mirror row HAS
 * them: a project without 20261021000000 returns no such key, and passing
 * `undefined ?? null` to updateBattery would erase what this phone recorded.
 * A value outside the set (the cloud CHECKs it, so only a hand edit) is left
 * out rather than allowed to abort the restore.
 */
function batteryRatingFields(b: any): Partial<DB.BatteryRow> {
  const out: Partial<DB.BatteryRow> = {};
  if ('rated_cca_source' in b && (b.rated_cca_source == null || DB.RATED_CCA_SOURCES.includes(b.rated_cca_source))) {
    out.rated_cca_source = b.rated_cca_source ?? null;
  }
  if ('rating_standard' in b && (b.rating_standard == null || DB.RATING_STANDARDS.includes(b.rating_standard))) {
    out.rating_standard = b.rating_standard ?? null;
  }
  return out;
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
/** The cloud's vehicle and battery rows, and each board's pairing time (E46: read before the push too - see adoptCloudMeta). */
export interface CloudMeta { vehicles: any[]; batteries: any[]; devices: Array<{ device_id: string; created_at: number | null }> }

export async function fetchCloudMeta(sb: any): Promise<CloudMeta> {
  // ⚠️ archived_at IS IN THE LIST BECAUSE THE SERVER RETURNS ONLY WHAT IS ASKED
  // FOR. The branches below read r.archived_at; without it in the select they
  // read undefined on every row, so a vehicle archived on one phone came back
  // active on the next - and the fake that had handed back whole rows let a
  // test pass over it.
  const { data: remoteV, error: vErr } = await sb
    .from('vehicles')
    .select('id,name,make,model,year,vin,plate,color,archived_at,created_at,updated_at')
    .is('deleted_at', null);
  if (vErr) throw new Error(`pull vehicles: ${vErr.message}`);
  // A refused battery read restores no batteries this run and stops nothing else, as it always has.
  const { data: remoteB } = await sb.from('batteries').select('*');
  // The boards' pairing times, for adoptCloudMeta only (the device pull reads its own select('*')). A refused read
  // adopts nothing, like the battery read.
  const { data: remoteDc } = await sb.from('devices').select('device_id,created_at');
  return { vehicles: remoteV ?? [], batteries: remoteB ?? [], devices: remoteDc ?? [] };
}

/**
 * ⚠️ E46: WHAT A DEVICE TAKES FROM THE CLOUD'S VEHICLE AND BATTERY ROWS WHATEVER THE updated_at - RUN BEFORE THE PUSH.
 * The push goes first in syncOnce, so a database a stale build restored (removed_at NULL, created_at stamped at the
 * restore, both with a NEWER updated_at than the cloud's) sent all of it back before the pull could repair anything:
 * the battery push carries created_at, and the guard lets a newer updated_at through (20261002050000). Only the
 * adoptions that are never edits run here - a removal, a NULL provenance column, an earlier created_at
 * (DB.adoptBatteryFromCloud, DB.adoptVehicleTimestamps); edits stay last-write-wins in pullEverything, after the push,
 * as before. Rows this device does not hold are left to the pull. Returns how many rows changed.
 */
export async function adoptCloudMeta(meta: CloudMeta): Promise<number> {
  let n = 0;
  for (const r of meta.vehicles) {
    if (await DB.getVehicle(r.id) && await DB.adoptVehicleTimestamps(r.id, r, { archivedAt: false })) n++;
  }
  for (const b of meta.batteries) {
    if (await DB.batteryById(b.id) && await DB.adoptBatteryFromCloud(b.id, b)) n++;
  }
  // An earlier pairing time. Here and not only in the pull: the devices push sends created_at and runs first, so a
  // board row holding a restore's later stamp would otherwise overwrite the mirror's original before any pull saw it.
  for (const d of meta.devices) {
    if (d?.device_id && await DB.adoptDeviceCreatedAt(d.device_id, d.created_at)) n++;
  }
  return n;
}

async function pullEverything(
  sb: any, localVehicleIds: string[], acc = false, vis = false,
): Promise<SyncResult['pulled']> {
  try {
    return await pullEverythingInner(sb, localVehicleIds, acc, vis);
  } finally {
    // E46: which build pulled last, and when (updated_at) - see restoredProvenanceRepair. Stamped even after a
    // failed pull: the marks it moved were moved by this build.
    try { await DB.setSyncWatermark(PULLED_BY_SCOPE, '', JS_BUILD); } catch { /* the repair just runs again */ }
  }
}

async function pullEverythingInner(
  sb: any, localVehicleIds: string[], acc: boolean, vis: boolean,
): Promise<SyncResult['pulled']> {
  const out = { vehicles: 0, cranks: 0, waveforms: 0, ocv: 0, readings: 0, quality: 0 };
  const known = new Set(localVehicleIds);
  // Anything deleted here but not yet accepted by the cloud must not come back
  // in the meantime - the push above may have failed, or been offline.
  for (const vid of await DB.pendingTombstones()) known.add(vid);

  const meta = await fetchCloudMeta(sb);
  const remoteV = meta.vehicles;

  for (const r of remoteV) {
    if (!known.has(r.id)) {
      // ⚠️ E46: WITH THE CLOUD'S OWN created_at, updated_at AND archived_at. createVehicle stamped this phone's
      // clock and archiveVehicle stamped it again, and the next push sent all three back: a fresh install signing in
      // on 2026-12-02 rewrote every one of Chris's vehicles to 17:52:00Z, archived ones included (phase1-parity).
      // Restored as archived if that is how it left, rather than reappearing in the fleet on every new device.
      await DB.createVehicle({
        id: r.id, name: r.name, make: r.make, model: r.model, year: r.year,
        vin: r.vin, plate: r.plate, color: r.color,
        created_at: r.created_at, updated_at: r.updated_at, archived_at: r.archived_at ?? null,
      });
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
      // Archive state travels with the edit, both directions - E46: with the edit's own archived_at (a route-
      // attribution boundary), not this phone's clock at the moment it heard about it; and when both copies are
      // archived the earlier stamp stays (DB.adoptVehicleTimestamps), so a stale restore's clock does not spread.
      await DB.adoptVehicleTimestamps(r.id, r, { archivedAt: true });
      // The edit keeps the stamp it was made with: re-stamped here, it bounced between the phones for ever.
      if (r.updated_at != null) await DB.stampUpdatedAt('vehicles', r.id, r.updated_at);
      out.vehicles++;
    } else if (local && await DB.adoptVehicleTimestamps(r.id, r, { archivedAt: false })) {
      // E46: an earlier created_at or archive stamp than this phone holds (it holds a restore's clock). Not an edit: updated_at stays,
      // and the push sends the repaired row because it differs from what was last sent.
      out.vehicles++;
    }
  }

  // ⚠️ merged_into IS THE CLOUD'S TO SET (OPEN_WORK E16): no phone writes it and the vehicle push does not send it,
  // so it needs no updated_at and a stale copy cannot roll it back. In its own query, so a project without the
  // column still syncs; a failed read leaves what this phone knew until the next pull.
  try {
    const { data: merges, error } = await sb.from('vehicles').select('id,merged_into').is('deleted_at', null);
    if (!error) for (const m of merges ?? []) if (await DB.setVehicleMergedInto(m.id, m.merged_into ?? null)) out.vehicles++;
  } catch { /* retried on the next pull */ }

  // Batteries, so a restored vehicle has a nameplate and - critically - its
  // baseline_resistance. Without that the health of every restored vehicle
  // falls back to the rated-CCA basis and reads differently from the phone it
  // came off.
  const remoteB = meta.batteries;
  for (const b of remoteB) {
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
          // ⚠️ E45: A REMOVAL IS STICKY. A mirror row whose removed_at another phone pushed back to NULL (a pre-E45
          // pull wrote NULL and a newer stamp) must not reopen the old battery here: the vehicle would lose its
          // attribution boundary (attributionStart) and adoptOrphanCranks would run unbounded (W1-075). Nothing in the
          // app un-removes a battery. The mirror keeps it the same way (migration 20261120150000, applied 2026-12-02).
          installed_at: b.installed_at, removed_at: b.removed_at ?? existing.removed_at,
          baseline_resistance: b.baseline_resistance, baseline_source: b.baseline_source,
          notes: b.notes,
          ...batteryRatingFields(b),
        });
        // As for vehicles: keep the edit's own stamp, or it bounces between the phones on every sync.
        if (b.updated_at != null) await DB.stampUpdatedAt('batteries', b.id, b.updated_at);
      }
      // ⚠️ E46: A REMOVAL THE CLOUD HAS IS ADOPTED WHATEVER THE updated_at, and the v22 rating provenance fills where
      // this phone holds NULL. The branch above runs only for a newer cloud row, and a stale restore (JS 50, the
      // built-in bundle of TestFlight build 11) left Luke's removed battery d836d453 current here with a NEWER stamp
      // than the cloud's - so it never ran, health lost its swap boundary (70 % Watch against 100 % Good) and the
      // charge chart drew the 95 hours it refuses after a swap. Never un-removes, never overwrites a value with NULL.
      if (await DB.adoptBatteryFromCloud(b.id, b)) out.vehicles++;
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
      // E45: the row's own stamps. createBattery stamped created_at with THIS phone's clock, and the battery push
      // sent it back, so the mirror's created_at became "when a second phone first pulled it".
      created_at: b.created_at, updated_at: b.updated_at,
      ...batteryRatingFields(b),
    });
  }

  const activeVehicles = new Set<string>(remoteV.map((r: any) => r.id));

  // E46: has a build other than this one pulled on this install since this build last did (an older bundle, say
  // after an update was rolled back)? Then every board's repair runs again - and its samples-window backfill
  // (pullDeviceData), because that build pulled under its own, narrower floor.
  const repairAll = await DB.newestPullMarkStamp(PULLED_BY_SCOPE) > await DB.syncStateStamp(PULLED_BY_SCOPE, '');
  if (repairAll) {
    await DB.clearSyncScope(PROVENANCE_REPAIR_SCOPE);
    await DB.clearSyncScope(SAMPLE_WINDOW_SCOPE);
  }
  const { data: remoteD } = await sb.from('devices').select('*');
  const localDevices = new Map((await DB.listDevices()).map((d) => [d.device_id, d]));
  // One device's failure is recorded and the others still restore; the first
  // is raised at the end so the caller's status line says so.
  const deviceFailures: string[] = [];
  for (const d of remoteD ?? []) {
    // ⚠️ THE SIMULATOR AND A GHOST ROW ARE NOT DEVICES. 200 of the 220 cloud
    // cranks were the demo board's (aabbcc010203, transport sim), re-downloaded
    // on every sync and wiped by removeDemoData; a 4-hex id is an advert
    // suffix the connect screen once stored, with no board behind it. Neither
    // gets a device row here, let alone measurements (appB:DB-SIM, APP-10).
    if (d.transport === 'sim' || !isDeviceId(d.device_id)) continue;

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
        // E45 visibility columns: absent from a project without the migration,
        // so undefined -> NULL, which upsertDevice's COALESCE keeps as "nothing newer".
        largest_free_block: d.largest_free_block ?? null, min_free_heap: d.min_free_heap ?? null,
        // E46: the cloud's pairing time, not this phone's clock (upsertDevice only ever moves it earlier).
        created_at: d.created_at ?? null,
      });
    } else if (localD) {
      // E46: the v25 heap columns an older build's restore left NULL, filled from the cloud (never over a value).
      if (await DB.fillDeviceNulls(d.device_id, d)) out.quality++;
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
        created_at: d.created_at ?? null,
      });
    }

    // A board whose vehicle was deleted keeps its pairing (so the deletion is
    // not undone by a device that points at nothing) but its history is not
    // restored: those are the measurements of a car this account removed.
    // An unpaired board (vehicle_id null) is a pre-commissioning download and
    // is restored.
    if (d.vehicle_id != null && !activeVehicles.has(d.vehicle_id)) continue;

    try {
      await pullDeviceData(sb, d, out, acc);
    } catch (e: any) {
      deviceFailures.push(`${d.device_id}: ${e?.message ?? String(e)}`);
    }
    // E46: what an older build's restore left NULL, once per install (restoredProvenanceRepair). Its own try: a
    // repair that fails is logged and runs again next sync; it never fails the restore.
    try {
      out.quality += await restoredProvenanceRepair(sb, d.device_id, acc, vis, repairAll);
    } catch (e: any) {
      logEvent({ category: 'sync', severity: 'warning', code: 'sync.provenance_repair_failed', deviceId: d.device_id,
        message: 'Filling in what an older app build left out of the restored history failed; it will be retried.',
        detail: e?.message ?? String(e) });
    }
    // ⚠️ E46: EVERY BOARD KEEPS THE SAME RAW-LOG WINDOW ON EVERY DEVICE. Only the BLE-synced board was ever pruned
    // (store.ts, after a board sync), so a device kept every other board's log for as long as it had been pulling
    // and the Trips tab and the charts differed by device. The prune never drops a sample the mirror has not seen.
    try { await DB.rollupAndPrune(d.device_id); } catch { /* retried after the next pull */ }
  }

  // ⚠️ THE PROBLEM LOG OF EVERY PHONE ON THE ACCOUNT (build 41). app_events was
  // pushed and never pulled, so Settings -> Problems & events on one phone
  // could not show what another phone recorded. In its own try: a project
  // without migration 20261002020000 (no synced_at) must not stop the restore.
  try {
    const appMark = await DB.syncWatermark('pull:app_events', '');
    const remoteE = await selectPaged((from, to) => sinceSyncedAt(sb
      .from('app_events')
      .select('id,epoch_ms,category,severity,code,message,detail,device_id,js_build,firmware,synced_at'), appMark)
      .order('epoch_ms', { ascending: true }).range(from, to));
    if (remoteE.length) {
      await DB.insertPulledAppEvents(remoteE.map((e: any) => ({
        id: e.id, epoch_ms: Number(e.epoch_ms), category: e.category, severity: e.severity, code: e.code,
        message: e.message, detail: e.detail ?? null, device_id: e.device_id ?? null,
        js_build: e.js_build ?? null, firmware: e.firmware ?? null,
      })));
      const seen = newestSyncedAt(remoteE);
      if (seen != null) await DB.setSyncWatermark('pull:app_events', '', Math.max(appMark, seen));
    }
  } catch (e: any) {
    deviceFailures.push(`problem log: ${e?.message ?? String(e)}`);
  }

  const { data: remoteA } = await sb.from('alerts').select('*');
  for (const a of remoteA ?? []) {
    try {
      await DB.upsertCloudAlert(a as any);
    } catch { /* one malformed alert must not abort a restore */ }
  }

  if (deviceFailures.length) throw new Error(deviceFailures[0]);
  return out;
}

/* ------------------------------------------------------------------------ *
 * The per-device restore, one table at a time, each past its own pull mark.
 *
 * ⚠️ THE MARK IS synced_at, THE SERVER'S INSERT STAMP - NOT seq, NOT epoch_s.
 * A mark on the row's own key assumes local and remote are prefixes of each
 * other, and on the case a restore exists for they are not: a monitor synced
 * to the cloud BEFORE the user signed in on a second phone leaves that phone
 * holding recent cranks and none of the history, so "newer than my newest"
 * returns nothing and the entire archive is skipped in silence. synced_at is
 * DEFAULT now() on insert and no upsert or trigger ever bumps it (DB-01), so
 * a row another phone adds later is caught whatever its seq, and the first
 * pull - mark 0, no filter - is still the full restore. Ten minutes of margin
 * covers a transaction's now() being earlier than its commit. The mark moves
 * to the newest synced_at SEEN, only after the local insert resolved.
 *
 * estimator_state and location_points have no synced_at; they re-read by
 * their own epoch with a wider margin, which only costs duplicate IGNOREs.
 * ------------------------------------------------------------------------ */

/** The newest synced_at among `rows`, as epoch seconds, or null if none parses. */
function newestSyncedAt(rows: any[]): number | null {
  let max: number | null = null;
  for (const r of rows) {
    const ms = typeof r.synced_at === 'string' ? Date.parse(r.synced_at) : NaN;
    if (Number.isFinite(ms)) max = Math.max(max ?? 0, Math.floor(ms / 1000));
  }
  return max;
}

/** Apply `gt(synced_at, mark - margin)` to a query, or nothing on a first pull. */
function sinceSyncedAt(q: any, mark: number, col = 'synced_at'): any {
  const since = pullSince(mark, PULL_SYNCED_AT_MARGIN_S);
  return since == null ? q : q.gt(col, new Date(since * 1000).toISOString());
}

/** The newest `changed_at` among `rows`, as epoch seconds (data_annotations' server stamp). */
function newestChangedAt(rows: any[]): number | null {
  return newestSyncedAt(rows.map((r) => ({ synced_at: r.changed_at })));
}

/* ------------------------------------------------------------------------ *
 * ⚠️ E46: THE ONE-TIME REPAIR OF ROWS AN OLDER BUILD RESTORED.
 *
 * Every restore write is INSERT OR IGNORE past a pull mark, so a column the restoring build did not know - or knew
 * and wrote NULL - is never read again (DB.nullProvenance names them, from the schema history). A fresh install of
 * TestFlight build 11 runs its built-in October bundle (JS 50) for its first session; a user who signs in then holds
 * every crank's capture_rev, every estimator row's flags / anchor_byte / firmware and every OCV row's soc_method /
 * firmware as NULL, for good. On 2026-12-02's rows that drew 95 extra hours on Luke's charge chart and banded 70 more
 * of the Corolla's.
 *
 * WHEN. Per board, gated by sync_state:
 *  - 'repair:restored_provenance' = the JS build that last ran it for that board; absent -> run. A new install has
 *    none, and an owner change wipes it (every build's resetSyncWatermarks deletes it; JS 50's deletes every row).
 *  - 'pull:by_build' = the build that last pulled, stamped (updated_at) at the end of every pull. If any other pull
 *    mark was stamped later, a build that knows nothing of this marker has pulled on this install since - an older
 *    bundle after a rolled-back update - and every board's repair mark is cleared, so it runs again.
 * WHAT. Only the keys this phone holds NULL, only the provenance columns, and only once the cloud has them (acc, vis):
 * crank seqs by `in` lists, the estimator, OCV and calibration rows by the span of their NULL keys. Every fill is
 * COALESCE(local, cloud), so a value this phone holds is never replaced and a NULL changes nothing. Returns rows
 * changed (pulled.quality, so the fleet repaints).
 * ------------------------------------------------------------------------ */

export const PROVENANCE_REPAIR_SCOPE = 'repair:restored_provenance';
export const PULLED_BY_SCOPE = 'pull:by_build';
const REPAIR_IN_CHUNK = 200;

export async function restoredProvenanceRepair(
  sb: any, id: string, acc: boolean, vis: boolean, force = false,
): Promise<number> {
  // Without the accuracy schema the cloud has none of these columns: nothing to fetch, and nothing marked done.
  if (!acc) return 0;
  if (!force && await DB.syncWatermark(PROVENANCE_REPAIR_SCOPE, id) > 0) return 0;
  const nulls = await DB.nullProvenance(id);
  let changed = 0;

  for (let i = 0; i < nulls.crankSeqs.length; i += REPAIR_IN_CHUNK) {
    const seqs = nulls.crankSeqs.slice(i, i + REPAIR_IN_CHUNK);
    const { data, error } = await sb.from('crank_events').select('seq,epoch_s,capture_rev,capture_rev_source')
      .eq('device_id', id).in('seq', seqs);
    if (error) throw new Error(`repair cranks: ${error.message}`);
    changed += await DB.adoptPulledCaptureRevs(id, (data ?? []).map((r: any) => ({
      seq: Number(r.seq), epoch_s: r.epoch_s ?? null, capture_rev: r.capture_rev ?? null,
      capture_rev_source: r.capture_rev_source ?? null,
    })));
  }

  if (nulls.estimator.n > 0) {
    const rows = await selectPaged((from, to) => sb.from('estimator_state').select('read_at,flags,anchor_byte,firmware')
      .eq('device_id', id).gte('read_at', nulls.estimator.from).lte('read_at', nulls.estimator.to)
      .order('read_at', { ascending: true }).range(from, to), 1000, 1_000_000);
    changed += await DB.fillEstimatorProvenance(id, rows);
  }

  if (nulls.ocv.n > 0) {
    const rows = await selectPaged((from, to) => sb.from('ocv_readings').select('epoch_s,soc_method,firmware')
      .eq('device_id', id).gte('epoch_s', nulls.ocv.from).lte('epoch_s', nulls.ocv.to)
      .order('epoch_s', { ascending: true }).range(from, to), 1000, 1_000_000);
    changed += await DB.fillOcvProvenance(id, rows);
  }

  if (nulls.calibration.n > 0) {
    const cols = `read_at,itc_counts_per_c,shunt_verified,zero_forced,self_current_set${vis ? ',temp_trim_c' : ''}`;
    const rows = await selectPaged((from, to) => sb.from('device_calibration').select(cols)
      .eq('device_id', id).gte('read_at', nulls.calibration.from).lte('read_at', nulls.calibration.to)
      .order('read_at', { ascending: true }).range(from, to), 1000, 1_000_000);
    changed += await DB.fillCalibrationProvenance(id, rows);
  }

  await DB.setSyncWatermark(PROVENANCE_REPAIR_SCOPE, id, JS_BUILD);
  return changed;
}

async function pullDeviceData(sb: any, d: any, out: SyncResult['pulled'], acc = false): Promise<void> {
  const id: string = d.device_id;
  // The oldest board epoch this pull brought, so the detectors re-judge rows
  // another phone restored into the past, not only the newest.
  let pulledFrom = Infinity;
  const saw = (t: unknown) => { const n = Number(t); if (Number.isFinite(n)) pulledFrom = Math.min(pulledFrom, n); };

  // ⚠️ THIS ONE SAT EXACTLY ON THE CAP. `.limit(1000)` against max_rows=1000
  // looks deliberate and is indistinguishable from the truncation - the 1001st
  // crank would simply never restore, with nothing to say so. Paged.
  const crankMark = await DB.syncWatermark('pull:crank_events', id);
  const remoteC = await selectPaged((from, to) => sinceSyncedAt(sb
    .from('crank_events').select('*').eq('device_id', id), crankMark)
    .order('seq', { ascending: true }).range(from, to));
  if (remoteC.length) {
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
      // startEpoch null: the mirror row already carries the attribution the
      // phone that recorded it decided on, so there is no boundary to apply
      // here (lead amendment B09 - the object form, with no boundary).
      out.cranks += await DB.insertCranks(id,
        batteryId == null ? null : { id: batteryId, startEpoch: null },
        group.map((c: any) => ({
          seq: c.seq, uptimeMs: c.uptime_ms, epochS: c.epoch_s,
          vRest: c.v_rest, vMin: c.v_min, iPeak: c.i_peak,
          durationMs: c.duration_ms, rInt: measuredRInt(c.r_int), ccaEst: c.cca_est,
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
    //
    // ⚠️ WITH THE SAME BOUNDARY THE CONNECT PATH USES (W1-075). Unbounded,
    // this ran on every sync and handed the new battery every NULL crank -
    // including the old battery's last starts, downloaded after the swap and
    // left NULL by insertCranks precisely because they predate it - so they
    // fed the new battery's permanent baseline. attributionStart is null for
    // a vehicle's first battery, which keeps the adopt-everything behaviour.
    if (d.vehicle_id) {
      const bat = await DB.currentBattery(d.vehicle_id);
      if (bat) await DB.adoptOrphanCranks(id, bat.id, await DB.attributionStart(bat.id, d.vehicle_id));
    }
    // v22: a capture revision another phone stamped, where this one has none.
    await DB.adoptPulledCaptureRevs(id, remoteC);
    for (const c of remoteC) saw(c.epoch_s);
    const seen = newestSyncedAt(remoteC);
    if (seen != null) await DB.setSyncWatermark('pull:crank_events', id, Math.max(crankMark, seen));
  }
  // E45 (a): a crank whose battery_id contradicts the time it was taken (a phone that did not know of a swap stamped
  // it) is put on the battery that was fitted then - on EVERY pull, not only one that brought cranks: the rows that
  // need it (1c8f5733cfae #36/#37) are usually already on the phone, and the battery row that decides it may be what
  // this pull just brought. The push re-sends what changed.
  if (d.vehicle_id) {
    try { await DB.reattributeCranksByTime(d.vehicle_id); } catch { /* retried on the next pull */ }
  }

  // ⚠️ WAVEFORMS: THE seq LIST FIRST, BODIES ONLY FOR WHAT IS MISSING. The
  // pull used to download `seq,points` for the 60 newest traces on EVERY sync
  // - about 2.4 MB for the 23 that exist - and then read each 107 KB local
  // body back just to learn it was already there (W2-131). The seqs cost a
  // few bytes each; the bodies are fetched in fives for the newest missing,
  // WAVEFORM_PULL_PER_RUN per run, so a fresh phone fills in over a few syncs
  // instead of one cellular download of everything ever recorded.
  const remoteSeqs: number[] = (await selectPaged((from, to) => sb
    .from('waveforms').select('seq').eq('device_id', id)
    .order('seq', { ascending: false }).range(from, to))).map((w: any) => Number(w.seq));
  const held = await DB.waveformSeqs(id);
  const missing = remoteSeqs.filter((seq) => !held.has(seq)).slice(0, WAVEFORM_PULL_PER_RUN);
  for (let i = 0; i < missing.length; i += 5) {
    const batch = missing.slice(i, i + 5);
    const { data: bodies, error: wErr } = await sb
      .from('waveforms').select('seq,points').eq('device_id', id).in('seq', batch);
    if (wErr) throw new Error(`pull waveforms: ${wErr.message}`);
    for (const w of bodies ?? []) {
      const pts = (w.points as [number, number, number][])
        .map(([tMs, volts, amps]) => ({ tMs, volts, amps }));
      await DB.saveWaveform(id, Number(w.seq), pts);
      out.waveforms++;
    }
  }

  // ⚠️ CONNECTION AND RESTART HISTORY FROM EVERY PHONE (build 41). link_events
  // was pushed and never pulled, so a board's PANICs that Luke's phone recorded
  // never reached Chris's Problems & events (2026-10-01). INSERT OR IGNORE on
  // the local key; the crash columns come too, so the restart is described.
  const linkMark = await DB.syncWatermark('pull:link_events', id);
  const remoteLinks = await selectPaged((from, to) => sinceSyncedAt(sb
    .from('link_events')
    .select('device_id,epoch_s,event,reason,reset_reason,uptime_ms,crash_flags,loop_phase,ble_phase,'
      + 'sampler_phase,bulk_op,exc_pc,ds_since_connect,ds_since_bulk,synced_at')
    .eq('device_id', id), linkMark)
    .order('epoch_s', { ascending: true }).range(from, to));
  if (remoteLinks.length) {
    await DB.insertPulledLinkEvents(remoteLinks.map((r: any) => ({
      device_id: r.device_id, epoch_s: Number(r.epoch_s), event: r.event, reason: r.reason ?? null,
      reset_reason: r.reset_reason ?? null, uptime_ms: r.uptime_ms == null ? null : Number(r.uptime_ms),
      crash_flags: r.crash_flags ?? null, loop_phase: r.loop_phase ?? null, ble_phase: r.ble_phase ?? null,
      sampler_phase: r.sampler_phase ?? null, bulk_op: r.bulk_op ?? null,
      exc_pc: r.exc_pc == null ? null : Number(r.exc_pc),
      ds_since_connect: r.ds_since_connect ?? null, ds_since_bulk: r.ds_since_bulk ?? null,
    })));
    for (const r of remoteLinks) saw(Number(r.epoch_s) - (r.uptime_ms == null ? 0 : Number(r.uptime_ms) / 1000));
    const seen = newestSyncedAt(remoteLinks);
    if (seen != null) await DB.setSyncWatermark('pull:link_events', id, Math.max(linkMark, seen));
  }

  // ⚠️ ROLLUPS AND SAMPLES ARE RESTORED TOO. They were pushed on every sync
  // and pulled by nothing, so a second phone - or a reinstall - came back
  // with cranks and no history behind them: the voltage trend empty, the
  // log gone, and no way to tell that anything was missing. Rollups first
  // because they are what the long-range chart reads.
  const rollMark = await DB.syncWatermark('pull:sample_rollups', id);
  const remoteR = await selectPaged((from, to) => sinceSyncedAt(sb
    .from('sample_rollups').select('*').eq('device_id', id), rollMark)
    .order('hour_s', { ascending: true }).range(from, to));
  if (remoteR.length) {
    // Carry n and the current envelope back too - the pull dropped all three,
    // so a restored phone got rollups that claimed zero samples and had no
    // a_min/a_max even when the mirror held them.
    await DB.insertRollups(id, remoteR.map((r: any) => ({
      hour_s: r.hour_s, v_min: r.v_min, v_max: r.v_max, v_avg: r.v_avg,
      a_min: r.a_min, a_max: r.a_max, a_avg: r.a_avg,
      temp_avg: r.temp_avg, soc_avg: r.soc_avg, n: r.n,
    })));
    const seen = newestSyncedAt(remoteR);
    if (seen != null) await DB.setSyncWatermark('pull:sample_rollups', id, Math.max(rollMark, seen));
  }

  // ⚠️ NEVER BELOW THE LOCAL PRUNE FLOOR (W2-129), AND THE SAME WINDOW ON EVERY DEVICE (E46): SAMPLE_PULL_FLOOR_S is
  // SAMPLE_RETENTION_S, the cloud's 30 days, and rollupAndPrune keeps exactly that for every board after the pull.
  // KEYSET-PAGED, NEWEST FIRST: 30 days of one board passes selectPaged's 100,000-row cap (112,538 rows for
  // 1c8f5733cfae on 2026-12-02), which would have dropped the oldest rows in silence.
  const nowSec = Math.floor(Date.now() / 1000);
  const sampleFloor = hourFloor(nowSec - SAMPLE_PULL_FLOOR_S);
  const sampleMark = await DB.syncWatermark('pull:samples', id);
  // ⚠️ E46: A BOARD PULLED UNDER A NARROWER WINDOW IS BACKFILLED ONCE - ONLY THE SPAN THE OLD FLOOR COULD HAVE LEFT OUT.
  // A row an older floor W dropped at pull time t had epoch_s < hourFloor(t - W) <= hourFloor(now - W), so one read of
  // [this floor, hourFloor(now - W)) with no synced_at filter finds every such row; the incremental pull below is
  // unchanged. Resetting the pull marks instead re-read the whole 30 days of every board on every existing install,
  // most of it rows the device already held (183,912 rows on a JS 81 phone that held 120,638 of them). W is the window
  // this board was last pulled under, or 14 days - every build before E46 (SAMPLE_PULL_FLOOR_S since 2026-10-01; 30
  // days before that, which leaves nothing to backfill). A board never pulled here (mark 0) gets the whole window from
  // the pull below. Marked per board, after its read succeeded, so a failed board tries again next sync.
  const windowWas = await DB.syncWatermark(SAMPLE_WINDOW_SCOPE, id);
  let backfill: any[] = [];
  if (windowWas !== SAMPLE_RETENTION_S && sampleMark > 0) {
    const oldTop = hourFloor(nowSec - (windowWas > 0 ? windowWas : LEGACY_SAMPLE_PULL_FLOOR_S));
    if (oldTop > sampleFloor) {
      backfill = await selectKeysetDesc((before, size) => {
        const q = sb.from('samples').select('*').eq('device_id', id).gte('epoch_s', sampleFloor).lt('epoch_s', oldTop);
        return (before == null ? q : q.lt('epoch_s', before)).order('epoch_s', { ascending: false }).limit(size);
      }, 'epoch_s');
    }
  }
  const remoteS = await selectKeysetDesc((before, size) => {
    const q = sinceSyncedAt(sb.from('samples').select('*').eq('device_id', id).gte('epoch_s', sampleFloor), sampleMark);
    return (before == null ? q : q.lt('epoch_s', before)).order('epoch_s', { ascending: false }).limit(size);
  }, 'epoch_s');
  const pulledS = backfill.length ? [...remoteS, ...backfill] : remoteS;
  if (pulledS.length) {
    // No cast: LogSample.tempC is nullable, as the column always was (cross:X-07).
    // insertPulledSamples, not insertSamples: see there (a fresh install no longer pushes its restore back).
    out.readings += await DB.insertPulledSamples(id, pulledS.map((r: any) => ({
      epochS: r.epoch_s, volts: r.volts, amps: r.amps, tempC: r.temp_c, soc: r.soc,
    })), nowSec);
    for (const r of pulledS) saw(r.epoch_s);
    // E46: a kept pre-crank anchor read from a shorter log is read again (crankAnchors.ts).
    const oldestPulled = pulledS.reduce((m: number, r: any) => Math.min(m, Number(r.epoch_s)), Infinity);
    forgetPreCrankAnchorsFrom(id, oldestPulled);
    forgetLogVerdictsFrom(id, oldestPulled);
    // The incremental read's own stamps only: the backfill is not filtered on synced_at.
    const seen = newestSyncedAt(remoteS);
    if (seen != null) await DB.setSyncWatermark('pull:samples', id, Math.max(sampleMark, seen));
  }
  if (windowWas !== SAMPLE_RETENTION_S) await DB.setSyncWatermark(SAMPLE_WINDOW_SCOPE, id, SAMPLE_RETENTION_S);

  // Same reasoning, and listOcv is ORDER BY epoch_s DESC - so index 0 is the
  // NEWEST, and using it as a floor skipped every older reading there was.
  const ocvMark = await DB.syncWatermark('pull:ocv_readings', id);
  const remoteO = await selectPaged((from, to) => sinceSyncedAt(sb
    .from('ocv_readings').select('*').eq('device_id', id), ocvMark)
    .order('epoch_s', { ascending: true }).range(from, to));
  if (remoteO.length) {
    // ⚠️ SKIP EPOCHS ALREADY HELD. recordOcv is INSERT OR REPLACE, so a row
    // re-read inside the margin would overwrite the phone's own reading with
    // the mirror's copy - the one direction this file forbids - and count as
    // "pulled". OCV rows are sparse, so the local set is cheap to read.
    const lowest = remoteO.reduce((m: number, o: any) => Math.min(m, o.epoch_s), Infinity);
    const held = new Set((await DB.listOcv(id, lowest, 100_000)).map((o) => o.epoch_s));
    // One transaction for the lot: recordOcv is a SELECT and an INSERT per
    // row, and autocommit made a restore fsync twice per reading.
    await DB.inTransaction(async () => {
      for (const o of remoteO) {
        if (held.has(o.epoch_s)) continue;
        // minGap 0: these are already rate-limited rows from the mirror, and
        // applying the live bound again would silently drop most of the history.
        // soc_method and firmware from 20261021000000; absent before it, so null -
        // never today's firmware stamped onto a past reading.
        if (await DB.recordOcv(id, {
          epochS: o.epoch_s, volts: o.volts, tempC: o.temp_c, soc: o.soc, restedS: o.rested_s,
          socMethod: o.soc_method ?? null, firmware: o.firmware ?? null,
        }, 0)) out.ocv++;
      }
    });
    const seen = newestSyncedAt(remoteO);
    if (seen != null) await DB.setSyncWatermark('pull:ocv_readings', id, Math.max(ocvMark, seen));
  }

  // ⚠️ ORDERED AND PAGED. This was `.select('*').limit(20000)` with no ORDER
  // BY at all, so the 1000-row cap returned an ARBITRARY thousand rows -
  // whichever the planner happened to emit first. A second phone therefore got
  // a random sample of the estimator series and no way to tell it was partial.
  // Per device and past read_at, with an hour's margin; INSERT OR IGNORE keyed
  // on (device_id, read_at), so a restore cannot double a reading, which would
  // weight that second twice in any fit made from the series.
  const estMark = await DB.syncWatermark('pull:estimator', id);
  const estSince = pullSince(estMark, PULL_ESTIMATOR_MARGIN_S);
  const remoteE = await selectPaged((from, to) => {
    const q = sb.from('estimator_state').select('*').eq('device_id', id);
    return (estSince == null ? q : q.gt('read_at', estSince))
      .order('read_at', { ascending: true }).range(from, to);
  });
  if (remoteE.length) {
    out.readings += await DB.insertCloudEstimatorStates(remoteE.map((r: any) => cloudEstimatorRow(r)));
    await DB.setSyncWatermark('pull:estimator', id,
      remoteE.reduce((m: number, r: any) => Math.max(m, Number(r.read_at) || 0), estMark));
  }

  // !! LOCATION IS PULLED PER DEVICE. DESCENDING, so even a capped read keeps
  // the NEWEST fixes - the only one of the five pulls whose ordering was
  // accidentally safe. The map only ever draws one drive, so the recent window
  // past the mark (24 h margin, for fixes iOS delivers late) is what a
  // restored phone actually needs; older fixes stay in the cloud and in the
  // export. One transaction per batch: 1120 autocommit inserts measured 384 ms
  // on a laptop, against 6 ms in one transaction, and a phone's NAND is slower.
  // ⚠️ E46: a first pull reads the raw-log window (LOCATION_PULL_FLOOR_S), not every fix ever, and every pull is
  // keyset-paged: the 100,000-row cap in selectPaged would otherwise drop the oldest routes in silence.
  const locMark = await DB.syncWatermark('pull:locations', id);
  const locSince = pullSince(locMark, PULL_LOCATION_MARGIN_S)
    ?? Math.floor(Date.now() / 1000) - LOCATION_PULL_FLOOR_S;
  const remoteL = await selectKeysetDesc((before, size) => {
    const q = sb.from('location_points').select('*').eq('device_id', id).gt('epoch_s', locSince);
    return (before == null ? q : q.lt('epoch_s', before)).order('epoch_s', { ascending: false }).limit(size);
  }, 'epoch_s');
  if (remoteL.length) {
    await DB.insertCloudLocations(remoteL.map((r: any) => ({
      device_id: id, epoch_s: r.epoch_s, lat: r.lat, lng: r.lng,
      accuracy_m: r.accuracy_m ?? null, speed_mps: r.speed_mps ?? null, altitude_m: r.altitude_m ?? null,
    })));
    await DB.setSyncWatermark('pull:locations', id,
      remoteL.reduce((m: number, r: any) => Math.max(m, Number(r.epoch_s) || 0), locMark));
  }

  if (acc) out.quality += await pullAccuracyTables(sb, id);

  // ⚠️ THE DETECTORS RUN LAST, OVER EVERYTHING NOW ON THE PHONE (plan B1.3). In
  // their own try: a detector failure decides nothing and must not turn a
  // restore into a failed sync - it is logged, and the rows are judged again
  // next run.
  try {
    const run = await runDetectors(id, { fromS: Number.isFinite(pulledFrom) ? pulledFrom : null });
    out.quality += run.written;
    if (run.failed.length) {
      logEvent({ category: 'sync', severity: 'warning', code: 'dq.detector_failed', deviceId: id,
        message: 'A data-quality check could not run; it will be retried.', detail: run.failed.join(', ') });
    }
  } catch (e: any) {
    logEvent({ category: 'sync', severity: 'warning', code: 'dq.detector_failed', deviceId: id,
      message: 'The data-quality checks could not run; they will be retried.', detail: e?.message ?? String(e) });
  }
}

/**
 * The accuracy-batch tables and the calibration series, from the mirror
 * (20261021000000). Only when accuracySchemaPresent said so.
 *
 * - data_annotations past `changed_at` (server time, moved by the update
 *   trigger), so a retraction or an extended interval made on another phone
 *   arrives - a synced_at mark would only ever see new rows;
 * - temp_references past `changed_at` (moved by guard_temp_reference_update),
 *   so a correction made on another phone arrives; last write wins;
 * - device_calibration past read_at with the estimator's margin (it has no
 *   server stamp), INSERT OR IGNORE.
 *
 * Returns how many rows it changed on this phone (E35: pulled.quality). ⚠️ AN
 * ANNOTATION-ONLY PULL REPAINTED NOTHING: 17 INTERLEAVED rows retracted in the
 * cloud on 2026-11-11 reached the phone, the vehicle screen read them on its
 * next open, and My Vehicles kept the fleet summary that still withheld Luke's
 * rest until something else refreshed it. A re-read row inside the margin
 * changes nothing and counts nothing, so an ordinary sync does not repaint.
 */
async function pullAccuracyTables(sb: any, id: string): Promise<number> {
  let changed = 0;
  const annMark = await DB.syncWatermark('pull:annotations', id);
  const remoteA = await selectPaged((from, to) => sinceSyncedAt(sb
    .from('data_annotations')
    .select('id,device_id,kind,from_s,to_s,source,detector,detector_version,params,note,retracted_at,'
      + 'created_at,updated_at,changed_at')
    .eq('device_id', id), annMark, 'changed_at')
    .order('changed_at', { ascending: true }).range(from, to));
  if (remoteA.length) {
    changed += await DB.insertPulledAnnotations(remoteA);
    const seen = newestChangedAt(remoteA);
    if (seen != null) await DB.setSyncWatermark('pull:annotations', id, Math.max(annMark, seen));
  }

  const refMark = await DB.syncWatermark('pull:temp_references', id);
  const remoteT = await selectPaged((from, to) => sinceSyncedAt(sb
    .from('temp_references').select('device_id,epoch_s,case_c,method,note,updated_at,changed_at').eq('device_id', id),
  refMark, 'changed_at')
    .order('changed_at', { ascending: true }).range(from, to));
  if (remoteT.length) {
    changed += await DB.insertPulledTempReferences(remoteT);
    const seen = newestChangedAt(remoteT);
    if (seen != null) await DB.setSyncWatermark('pull:temp_references', id, Math.max(refMark, seen));
  }

  const calMark = await DB.syncWatermark('pull:calibration', id);
  const calSince = pullSince(calMark, PULL_ESTIMATOR_MARGIN_S);
  const remoteK = await selectPaged((from, to) => {
    const q = sb.from('device_calibration').select('*').eq('device_id', id);
    return (calSince == null ? q : q.gt('read_at', calSince)).order('read_at', { ascending: true }).range(from, to);
  });
  if (remoteK.length) {
    changed += await DB.insertCloudCalibrations(remoteK);
    await DB.setSyncWatermark('pull:calibration', id,
      remoteK.reduce((m: number, r: any) => Math.max(m, Number(r.read_at) || 0), calMark));
  }
  return changed;
}

/**
 * A mirrored estimator row as the local table takes it. Explicit, like the
 * push: anchored arrives as a Postgres boolean and is stored 1/0; the three
 * 0.28 columns and park_open are `?? null` because a row written before their
 * migration has no such key; `flags`, `anchor_byte` and `firmware` likewise
 * (20261021000000 mirrors them).
 */
function cloudEstimatorRow(r: any): DB.EstimatorStateRow {
  return {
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
    // 20261021000000; absent from a row written before it, so null.
    flags: r.flags ?? null, anchor_byte: r.anchor_byte ?? null, firmware: r.firmware ?? null,
    min_free_heap: r.min_free_heap ?? null,
    fs_free_blocks: r.fs_free_blocks ?? null, fs_free_min_blocks: r.fs_free_min_blocks ?? null,
    waves_stored: r.waves_stored ?? null, last_save_result: r.last_save_result ?? null,
    saves_refused: r.saves_refused ?? null,
  };
}

/* ------------------------------------------------------------------------ *
 * The pushes, one table each, every one followed by the mapper it sends.
 *
 * ⚠️ THE ORDER OF THESE DEFINITIONS IS LOAD-BEARING. cloudSchemaDrift.test.ts
 * reads this file off disk and takes, for each `upsertChunked('<table>', ...)`
 * call, the first `=> ({ ... })` body that follows it before the next call as
 * that table's column list. So a mapper sits directly after the single push
 * that uses it, is written as an arrow returning an object literal, and no
 * other `=> ({` may stand between the two. Move one and the guard that caught
 * nine unmigrated crank columns reports the wrong table's columns, or none.
 * ------------------------------------------------------------------------ */

async function pushDevices(ownerId: string, devices: DB.DeviceRow[], vis = false): Promise<void> {
  await upsertChunked('devices', devices.map((d) => deviceRow(d, ownerId, JS_BUILD, vis)), 'owner_id,device_id');
}

/**
 * The device row the mirror receives. peripheral_id is per-install and never
 * leaves the phone; zeroed has no cloud column; last_raw_state_error is
 * local-only diagnostics (B03). The health columns are present only when this
 * phone has observed them: a phone that never read STATUS must not NULL what
 * a phone that did wrote (appA:APP-02), which is the same COALESCE rule
 * upsertDevice applies locally.
 */
export const deviceRow = (d: DB.DeviceRow, ownerId: string, jsBuild: number | null = null, vis = false): Row => ({
  device_id: d.device_id, owner_id: ownerId, vehicle_id: d.vehicle_id,
  label: d.label, firmware: d.firmware, hardware: d.hardware,
  transport: d.transport, last_seen_at: d.last_seen_at,
  created_at: d.created_at,
  ...known({
    clock_epoch_s: d.clock_epoch_s, clock_uptime_ms: d.clock_uptime_ms,
    free_heap: d.free_heap, last_error_code: d.last_error_code,
  }),
  // The app build that wrote this row (20261001170000). With firmware beside
  // it, every later measurement is dated to a known pair of code versions.
  // pushDevices passes JS_BUILD; absent when not given, like the health set.
  ...known({ js_build: jsBuild }),
  // Firmware 0.47.0 Status bytes 8-15 (E45 visibility migration): with the
  // schema, and only when this phone has read them.
  ...(vis ? known({ largest_free_block: d.largest_free_block, min_free_heap: d.min_free_heap }) : {}),
});

/**
 * ⚠️ MIRRORED LIKE ANY OTHER MEASUREMENT. The whole point of keeping the raw
 * accumulators is being able to re-derive algorithms from them later, which
 * means they have to survive losing the phone.
 */
async function pushEstimatorState(ownerId: string, deviceId: string, acc = false): Promise<void> {
  // ⚠️ WATERMARKED, AND THAT FIXES TWO THINGS. Every push re-read and re-sent
  // the whole series (about 5.5 MB/day of identical upserts), and the read
  // behind it is `LIMIT 5000 ORDER BY read_at ASC` - so past 5000 local rows,
  // about six months in, the NEWEST readings silently stopped uploading while
  // the oldest 5000 went up again and again (W1-095). Past a mark the limit
  // is a page, and a partial push still advances.
  const mark = await DB.syncWatermark('estimator', deviceId);
  const rows = await DB.estimatorStateForSync(deviceId, pushSince(mark, ESTIMATOR_PUSH_OVERLAP_S, 0));
  if (!rows.length) return;
  await upsertChunked('estimator_state', rows.map((r) => estimatorRow(r, ownerId, acc)), 'owner_id,device_id,read_at');
  // Only after the upsert resolved - a refused group threw above.
  await DB.setSyncWatermark('estimator', deviceId, rows.reduce((m, r) => Math.max(m, r.read_at), mark));
}

/**
 * One reading of the board's accumulators, as the mirror stores it.
 *
 * ⚠️ park_open AND anchored CROSS A TYPE BOUNDARY AND ARE CONVERTED EXPLICITLY.
 * SQLite has no boolean, so they are stored 1/0; the Supabase columns are real
 * `boolean`s. Converting here costs nothing and does not depend on being right
 * about how PostgREST coerces a JSON number.
 *
 * ⚠️ flags GOES UP ONLY WITH THE ACCURACY SCHEMA (acc): before 20261021000000
 * RawState byte 2 was kept locally and only park_rest_net was a cloud column,
 * and sending it to a project without the column refuses the series. The three
 * 0.28 columns travel only when the board reported them, so a 0.22-0.27
 * board's rows match today's production schema and a 0.28 board's rows are
 * refused - and retried - until migration 20261001121000 is applied. A
 * rectified (pre-0.28) park integral and an unknown one are different facts:
 * park_rest_net 0 goes up as FALSE, null stays absent.
 */
export const estimatorRow = (r: DB.EstimatorStateRow, ownerId: string, acc = false): Row => ({
  owner_id: ownerId, device_id: r.device_id, read_at: r.read_at,
  anchored: r.anchored !== 0,
  trip_chg_as: r.trip_chg_as, trip_dsg_as: r.trip_dsg_as,
  gains_chg: r.gains_chg, gains_dsg: r.gains_dsg,
  last_ocv_volts: r.last_ocv_volts, last_ocv_temp_c: r.last_ocv_temp_c,
  last_ocv_epoch: r.last_ocv_epoch, last_ocv_rested_s: r.last_ocv_rested_s,
  state_saved_at: r.state_saved_at, reboots: r.reboots, rated_cca: r.rated_cca,
  ocv_method: r.ocv_method, ocv_v0: r.ocv_v0, ocv_v1: r.ocv_v1, ocv_v2: r.ocv_v2,
  ocv_extrapolated: r.ocv_extrapolated,
  park_as: r.park_as, park_seconds: r.park_seconds,
  park_rest_as: r.park_rest_as, park_rest_seconds: r.park_rest_seconds,
  park_open: r.park_open == null ? null : r.park_open !== 0,
  ...known({
    capacity_ah: r.capacity_ah,
    park_rest_net: r.park_rest_net == null ? null : r.park_rest_net !== 0,
    min_free_heap: r.min_free_heap,
    // Firmware 0.30.0 storage health (migration 20261002020000). Absent unless
    // the board reported it, so an older board's rows still match a project
    // without the migration.
    fs_free_blocks: r.fs_free_blocks, fs_free_min_blocks: r.fs_free_min_blocks,
    waves_stored: r.waves_stored, last_save_result: r.last_save_result,
    saves_refused: r.saves_refused,
  }),
  // 20261021000000, only once accuracySchemaPresent found it, and only when
  // known: RawState byte 2 and byte 1 as decoded, and the firmware.
  ...(acc ? known({
    flags: r.flags, anchor_byte: r.anchor_byte, firmware: r.firmware,
  }) : {}),
});

/**
 * ⚠️ THE CALIBRATION A READING WAS TAKEN UNDER, WHICH USED TO STAY ON THE
 * PHONE (W1-051). One row per Config read: the zero and its temperature, the
 * trims, and on 0.28 the ADC's frame-integrity counters. A current or an
 * amp-hour figure in the mirror is only defensible next to the zero state it
 * was measured under; kept locally, that provenance went with the phone.
 * Watermarked on read_at (the PHONE's clock) like the other series; the
 * hour of overlap re-sends a snapshot re-read within the same second, which
 * the local INSERT OR REPLACE can rewrite.
 */
async function pushCalibration(ownerId: string, deviceId: string, acc = false, vis = false): Promise<void> {
  const mark = await DB.syncWatermark('calibration', deviceId);
  const rows = await DB.deviceCalibrationForSync(deviceId, pushSince(mark, ESTIMATOR_PUSH_OVERLAP_S, 0));
  if (!rows.length) return;
  await upsertChunked('device_calibration', rows.map((r) => calibrationRow(r, ownerId, acc, vis)), 'owner_id,device_id,read_at');
  await DB.setSyncWatermark('calibration', deviceId, rows.reduce((m, r) => Math.max(m, r.read_at), mark));
}

/**
 * One calibration snapshot as the mirror stores it: an explicit column list,
 * and the four flags converted from SQLite's 0/1 to real booleans. NULL stays
 * NULL - a 0.22-0.27 board did not report the 0.28 fields, and "false" or
 * "0 bad frames" would be a measurement nobody made.
 */
export const calibrationRow = (r: DB.DeviceCalibrationRow, ownerId: string, acc = false, vis = false): Row => ({
  owner_id: ownerId, device_id: r.device_id, read_at: r.read_at,
  calibrated_at: r.calibrated_at,
  volts_calibrated: r.volts_calibrated == null ? null : r.volts_calibrated !== 0,
  zeroed: r.zeroed == null ? null : r.zeroed !== 0,
  zero_temp_c: r.zero_temp_c, shunt_micro_ohm: r.shunt_micro_ohm,
  v_gain_ppm: r.v_gain_ppm, v_offset_uv: r.v_offset_uv, zero_counts: r.zero_counts,
  crc_proven: r.crc_proven == null ? null : r.crc_proven !== 0,
  crc_enforced: r.crc_enforced == null ? null : r.crc_enforced !== 0,
  crc_bad: r.crc_bad, reinits: r.reinits,
  // 0.34.0 Config fields (20261021000000): with the schema, and only when reported.
  ...(acc ? known({
    itc_counts_per_c: r.itc_counts_per_c,
    shunt_verified: r.shunt_verified == null ? null : r.shunt_verified !== 0,
    zero_forced: r.zero_forced == null ? null : r.zero_forced !== 0,
    self_current_set: r.self_current_set == null ? null : r.self_current_set !== 0,
  }) : {}),
  // The `cal temp` trim this snapshot was taken under (firmware 0.47.0 Status
  // byte 5; E45 visibility migration): with the schema, and only when reported.
  ...(vis ? known({ temp_trim_c: r.temp_trim_c }) : {}),
});

/**
 * !! ROUTES GET THEIR OWN try, AND THE REASON IS THE TABLE'S AGE. It is among
 * the newest things in the schema, so it is the one most likely to be missing
 * from a project whose migrations have not been pushed - and a device that
 * cannot upload its identity because a map table is absent is a battery
 * monitor broken by a convenience feature.
 */
async function pushLocations(ownerId: string, deviceId: string): Promise<void> {
  // ⚠️ E45: A ROUTE GOES UP UNDER A BOARD ONLY WITH THAT BOARD'S ENGINE BEHIND IT.
  // First the routes this phone held for the board's word are decided from its
  // log (lib/routeHolds): the car's are copied into location_points and the
  // mark lowered so they go up below. Then the fixes the board's log shows were
  // NOT the car's (another car leaving its parked spot - 4,928 of them under the
  // Silverback Corolla, E44) are left out of the push, as every screen leaves
  // them out; the mark still passes them, so they are not offered again.
  await resolveRouteHolds(deviceId);
  // A month of driving is ~30,000 fixes, and every one went up on every push
  // (W1-095). The 24 h overlap is for iOS delivering deferred background fixes
  // late, stamped with the time they were taken.
  const mark = await DB.syncWatermark('locations', deviceId);
  const since = pushSince(mark, LOCATION_PUSH_OVERLAP_S, 0);
  const fixes = await DB.locationsForSync(deviceId, since);
  if (!fixes.length) return;
  const { fixes: theCars, failed } = await attributedLocations(deviceId, since + 1, fixes[fixes.length - 1].epoch_s);
  // E48 review: a read that failed says nothing about which fixes are the car's - nothing goes up, and the mark stays
  // where it is so that the next push offers them again.
  if (failed) return;
  if (theCars.length) {
    await upsertChunked('location_points', theCars.map((p) => locationRow(p, ownerId)), 'owner_id,device_id,epoch_s');
  }
  await DB.setSyncWatermark('locations', deviceId, fixes.reduce((m, p) => Math.max(m, p.epoch_s), mark));
}

export const locationRow = (p: DB.LocationPoint, ownerId: string): Row => ({
  owner_id: ownerId, device_id: p.device_id, epoch_s: p.epoch_s,
  lat: p.lat, lng: p.lng,
  accuracy_m: p.accuracy_m, speed_mps: p.speed_mps, altitude_m: p.altitude_m,
});

/**
 * ⚠️ THE EVIDENCE FOR THE ONE COMPLAINT WE COULD NOT INVESTIGATE. See the
 * header of 20260929120000_link_events.sql - these were recorded locally and
 * pushed nowhere, so "it keeps disconnecting" could only ever be answered
 * from the reporter's own handset.
 */
async function pushLinkEvents(ownerId: string, deviceId: string): Promise<void> {
  // ⚠️ PAST A MARK, OLDEST FIRST, OR THE PUSH STARVES. The read was the newest
  // 5000 with no lower bound, so a link that flapped for long enough re-sent
  // the same five thousand rows for ever and never sent the ones beyond them -
  // for the one table that holds the disconnect evidence (W1-067). With the
  // mark, 5000 is a page: a partial push advances and the next run continues.
  const mark = await DB.syncWatermark('link_events', deviceId);
  const events = await DB.linkEventsForSync(deviceId, pushSince(mark, LINK_PUSH_OVERLAP_S, 0));
  if (!events.length) return;
  await upsertChunked('link_events', events.map((r) => linkEventRow(r, ownerId)), 'owner_id,device_id,epoch_s,event');
  await DB.setSyncWatermark('link_events', deviceId, events.reduce((m, r) => Math.max(m, r.epoch_s), mark));
}

/** Overlap re-sent each run; the upsert on (owner_id, id) makes it free. */
export const APP_EVENT_PUSH_OVERLAP_MS = 3_600_000;

/**
 * The app's own failure log (Settings -> Problems & events), past a
 * watermark in milliseconds, oldest first so a partial push still advances.
 * Not per device: an exception or a cloud failure belongs to no board.
 */
async function pushAppEvents(ownerId: string): Promise<void> {
  const mark = await DB.syncWatermark('app_events', '');
  const events = await DB.appEventsForSync(pushSince(mark, APP_EVENT_PUSH_OVERLAP_MS, 0));
  if (!events.length) return;
  await upsertChunked('app_events', events.map((e) => ({
    owner_id: ownerId, id: e.id, epoch_ms: e.epoch_ms, category: e.category, severity: e.severity,
    code: e.code, message: e.message, detail: e.detail, device_id: e.device_id,
    js_build: e.js_build, firmware: e.firmware,
  })), 'owner_id,id');
  await DB.setSyncWatermark('app_events', '', events.reduce((m, e) => Math.max(m, e.epoch_ms), mark));
}

type LinkEventForSync = Awaited<ReturnType<typeof DB.linkEventsForSync>>[number];

/**
 * reset_reason and uptime_ms - the boot evidence an 'up' carries from 0.26
 * firmware (appA:APP-02) - go only when the board reported them, so a 'down'
 * and a reportless 'up' still match a project without migration
 * 20261001120000, and an 'up' with evidence is refused and retried until it
 * is applied. null here means "not reported", never 0.
 */
export const linkEventRow = (r: LinkEventForSync, ownerId: string): Row => ({
  owner_id: ownerId, device_id: r.device_id, epoch_s: r.epoch_s,
  event: r.event, reason: r.reason,
  ...known({ reset_reason: r.reset_reason, uptime_ms: r.uptime_ms }),
  // The crash report from a 0.29+ board (migration 20261001190000), the same
  // way: absent unless reported, so a 0.25.0 board's rows still match a
  // project without that migration and a 0.29 'up' waits on the phone for it.
  ...known({
    crash_flags: r.crash_flags, loop_phase: r.loop_phase, ble_phase: r.ble_phase,
    sampler_phase: r.sampler_phase, bulk_op: r.bulk_op, exc_pc: r.exc_pc,
    ds_since_connect: r.ds_since_connect, ds_since_bulk: r.ds_since_bulk,
  }),
});

/**
 * ⚠️ INCREMENTAL, PAST A WATERMARK. This read every crank ever recorded on
 * every run - correct, because the upsert is idempotent, but O(all data) on
 * a push that now happens automatically after each device sync rather than
 * when somebody presses a button. Oldest-first so a partial upload still
 * moves the mark forward instead of retrying from zero for ever.
 *
 * Returns rows sent and the crank mark after this run, which the waveform
 * push needs: a trace may only go up once its summary is in the mirror.
 */
async function pushCranks(ownerId: string, deviceId: string, acc = false): Promise<{ sent: number; mark: number }> {
  const crankMark = await DB.syncWatermark('cranks', deviceId);
  const cranks = await DB.listCranksForSyncSince(deviceId, crankMark, 500);
  const sent = await upsertChunked('crank_events', cranks.map((c) => crankRow(c, deviceId, ownerId, acc)), 'owner_id,device_id,seq');
  // Only after the upsert resolved. A throw above leaves the mark alone and
  // the next run re-sends, which an upsert makes free.
  const mark = cranks.reduce((m, c) => Math.max(m, c.seq), crankMark);
  if (cranks.length) await DB.setSyncWatermark('cranks', deviceId, mark);
  return { sent, mark };
}

/**
 * ⚠️ RE-KEYED CRANKS NEVER PASS THE SEQ MARK. A start a renumbered board took
 * under a number the phone already held is stored under a negative key
 * (src/domain/crankKey.ts), below every 'cranks' watermark, so pushCranks can
 * never reach it. The mirror is asked which re-keys it holds (and their
 * capture revisions, with the accuracy schema), and only the missing or
 * changed ones go up - an upsert on the same (owner_id, device_id, seq) the
 * plain rows use, so a second phone that derived the same key from the same
 * record writes the same row, never a second one.
 *
 * Returns rows sent and every re-key the mirror holds afterwards, which the
 * waveform push needs (waveforms_crank_fk).
 */
async function pushRekeyedCranks(
  sb: any, ownerId: string, deviceId: string, acc = false,
): Promise<{ sent: number; inMirror: Set<number> }> {
  const local = await DB.listRekeyedCranksForSync(deviceId);
  if (!local.length) return { sent: 0, inMirror: new Set() };
  // E45 (a): battery_id too, so a re-key reattributeCranksByTime corrected goes up (re-keys are below the seq mark) -
  // only when time attribution backs this phone's id (rekeyBatteryStale), so two phones can never ping-pong one row.
  const remote = new Map<number, { rev: number | null; battery: string | null }>((await selectPaged((from, to) => sb
    .from('crank_events').select(acc ? 'seq,capture_rev,battery_id' : 'seq,battery_id').eq('device_id', deviceId).lt('seq', 0)
    .order('seq', { ascending: true }).range(from, to))).map((r: any) => [Number(r.seq), { rev: r.capture_rev ?? null, battery: r.battery_id ?? null }]));
  let bats: Awaited<ReturnType<typeof DB.batteriesOfDevice>> = [];
  try { bats = await DB.batteriesOfDevice(deviceId); } catch { bats = []; }
  const stale = local.filter((c) => !remote.has(c.seq)
    || (acc && c.captureRev != null && remote.get(c.seq)!.rev !== c.captureRev)
    || DB.rekeyBatteryStale(c.batteryId, remote.get(c.seq)!.battery, DB.coveringBattery(c.epochS, bats)));
  const sent = stale.length
    ? await upsertChunked('crank_events', stale.map((c) => crankRow(c, deviceId, ownerId, acc)), 'owner_id,device_id,seq')
    : 0;
  return { sent, inMirror: new Set([...remote.keys(), ...stale.map((c) => c.seq)]) };
}

/**
 * A crank summary as the mirror stores it.
 *
 * battery_id is the battery this crank was RECORDED against, or null - never
 * the vehicle's current battery. `?? current?.id` here re-attributed every
 * unassigned crank to whichever battery was current at push time, so after a
 * replacement the new battery inherited the worn one's history in the mirror
 * and its SoH read low (appB:APP-BATT item 6).
 *
 * The contract-v2 fields are null on a v1 device and left null here rather
 * than defaulted - 0 A of peak charge and 0 ms to the minimum are both real
 * readings, so a default would fabricate measurements in the cloud.
 */
export const crankRow = (
  c: CrankEvent & { batteryId: string | null; captureRev?: number | null; captureRevSource?: string | null },
  deviceId: string, ownerId: string, acc = false,
): Row => ({
  owner_id: ownerId, device_id: deviceId, seq: c.seq,
  // ⚠️ E45: NO battery_id KEY WHEN IT IS NULL. A crank whose push mark moved back (reattributeCranksByTime,
  // setCaptureRev) is re-sent with the rows after it, and an upsert that names battery_id = NULL would wipe an
  // attribution another phone gave the mirror's copy. Omitted, an insert takes the column's NULL default and an update
  // leaves it (upsertChunked groups rows by key set).
  ...(c.batteryId != null ? { battery_id: c.batteryId } : {}),
  epoch_s: c.epochS, uptime_ms: c.uptimeMs,
  v_rest: c.vRest, v_min: c.vMin, i_peak: c.iPeak,
  duration_ms: c.durationMs, r_int: c.rInt, cca_est: c.ccaEst,
  temp_c: c.tempC, sample_count: c.sampleCount, flags: c.flags,
  bucket_ms: c.bucketMs, pre_points: c.prePoints,
  v_max: c.vMax, i_max: c.iMax, i_at_vmin: c.iAtVmin,
  t_vmin_ms: c.tVminMs, t_ipeak_ms: c.tIpeakMs,
  t_recover_ms: c.tRecoverMs, t_catch_ms: c.tCatchMs,
  // The capture revision (20261021000000), with the schema and only when known.
  ...(acc ? known({ capture_rev: c.captureRev, capture_rev_source: c.captureRevSource }) : {}),
});

/**
 * ⚠️ THE WAVEFORM IS THE ONLY THING HERE THAT CANNOT BE RE-COLLECTED, and it
 * lived on one phone. Pushed AFTER the crank rows because waveforms_crank_fk
 * references (owner_id, device_id, seq) - so only traces whose seq is at or
 * below the crank mark AFTER this run's summary push are candidates; one whose
 * summary was refused waits for the next run rather than failing the key.
 *
 * ⚠️ NOT `cranks` FROM THE PUSH ABOVE - THAT IS ONLY THE ONES PAST THE
 * WATERMARK, AND A WAVEFORM IS ALWAYS FETCHED LATER THAN ITS SUMMARY. The
 * crank mark advances the moment the summaries upload; waveforms are
 * deliberately not pulled during a device sync, they are fetched on demand
 * when the user opens an event or taps "Download graph". By then the mark is long
 * past that seq, so a 'waveforms' mark would never see the trace - the one
 * artefact this codebase repeatedly calls irreplaceable.
 *
 * ⚠️ SO THE MIRROR IS ASKED WHICH seqs IT HOLDS, AND ONLY THE REST GO UP. The
 * previous answer - re-send every local trace and let the upsert skip - was
 * 1.1-1.3 MB per push today and grew with every trace ever downloaded; the
 * mirror reported 122 MB/day of waveform bodies against 23 stored traces
 * (W2-125). It also read the cranks through `listCranksForSyncSince(.., 0,
 * 1000)`, ASC with LIMIT 1000, so past a thousand cranks the newest traces
 * were never mirrored at all (W2-126). One extra `select seq` per device per
 * push buys both. If THAT read fails, the trace push is skipped for this
 * device and reported - an unanswerable question is never "it has everything".
 */
async function pushWaveforms(
  sb: any, ownerId: string, deviceId: string, crankMark: number, rekeyedInMirror: ReadonlySet<number> = new Set(),
): Promise<number> {
  const remote = new Set<number>((await selectPaged((from, to) => sb
    .from('waveforms').select('seq').eq('device_id', deviceId)
    .order('seq', { ascending: true }).range(from, to))).map((r: any) => Number(r.seq)));
  const local = await DB.waveformSeqs(deviceId);
  // A re-keyed trace (seq < 0) is below every mark; it goes up once ITS summary is in the mirror.
  const candidates = [...local].filter((seq) => !remote.has(seq)
    && (seq < 0 ? rekeyedInMirror.has(seq) : seq <= crankMark)).sort((a, b) => a - b);

  // Built one trace at a time and flushed by bytes, so a phone holding
  // hundreds of traces never has them all serialized in memory at once.
  let sent = 0;
  let waveRows: Row[] = [];
  let bytes = 0;
  const flush = async () => {
    sent += await upsertChunked('waveforms', waveRows, 'owner_id,device_id,seq', { maxBytes: WAVEFORM_MAX_BYTES });
    waveRows = [];
    bytes = 0;
  };
  for (const seq of candidates) {
    // getWaveform rebuilds the axis from the crank's bucket_ms and pre_points,
    // so a trace sent for the FIRST time goes up on the right axis. It does
    // not repair one already in the mirror: `candidates` holds only seqs the
    // mirror lacks, so a copy the old packer rounded is never re-sent
    // (W1-057). That repair is a live write - OPEN_WORK "Cloud waveforms".
    const pts = await DB.getWaveform(deviceId, seq);
    if (!pts?.length) continue;
    const row = waveformRow(ownerId, deviceId, seq, pts);
    const b = JSON.stringify(row).length;
    if (waveRows.length && bytes + b > WAVEFORM_MAX_BYTES) await flush();
    waveRows.push(row);
    bytes += b;
  }
  if (waveRows.length) await flush();
  return sent;
}

/**
 * Same [tMs, volts, amps] packing the phone uses. A transform here is where a
 * unit error would enter, and this data path has already shipped one of those.
 */
export const waveformRow = (ownerId: string, deviceId: string, seq: number, pts: WaveformPoint[]): Row => ({
  // `seq: seq`, not the shorthand: the drift guard reads `name:` pairs.
  owner_id: ownerId, device_id: deviceId, seq: seq,
  points: pts.map((p) => [Math.round(p.tMs * 1000) / 1000, p.volts, p.amps]),
  n_points: pts.length,
});

/**
 * Rested open-circuit readings. Sparse by construction - a handful a week -
 * so these go up whole rather than rolled up.
 *
 * ⚠️ THE OCV WATERMARK WAS WRITTEN AND NEVER READ, so the full history went
 * up on every sync while the mark quietly accumulated - and worse, it was
 * written under whichever device the loop was on rather than the one the
 * readings belong to. Removed rather than wired up: OCV rows are sparse by
 * construction, so re-upserting them is cheap and a watermark here buys
 * nothing but a way to be wrong.
 */
async function pushOcv(ownerId: string, deviceId: string, acc = false): Promise<number> {
  const ocv = await DB.listOcv(deviceId, 0, 2000);
  return upsertChunked('ocv_readings', ocv.map((o) => ocvRow(o, ownerId, acc)), 'owner_id,device_id,epoch_s');
}

/**
 * soc_method and firmware are provenance the cloud gained in 20261021000000:
 * sent only once accuracySchemaPresent found it, and only when known, so a
 * project without the migration still accepts every reading (B03).
 */
export const ocvRow = (o: DB.OcvRow, ownerId: string, acc = false): Row => ({
  owner_id: ownerId, device_id: o.device_id, epoch_s: o.epoch_s,
  volts: o.volts, temp_c: o.temp_c, soc: o.soc, rested_s: o.rested_s,
  ...(acc ? known({ soc_method: o.soc_method, firmware: o.firmware }) : {}),
});

/**
 * ⚠️ THE DATA-QUALITY ANNOTATIONS (20261021000000), past a watermark on the
 * phone's updated_at. A retraction bumps updated_at, so it goes up like an
 * edit; the cloud trigger keeps the earliest retraction and refuses to let a
 * stale or foreign-source copy roll a row back. Never deleted, anywhere.
 */
async function pushAnnotations(ownerId: string, deviceId: string): Promise<void> {
  const mark = await DB.syncWatermark('annotations', deviceId);
  const since = pushSince(mark, ANNOTATION_PUSH_OVERLAP_S, 0);
  // ⚠️ PAGED BY (updated_at, id), NOT BY updated_at ALONE. One detector run
  // stamps every row it writes with the same second; if that is more than a
  // page, re-reading "updated_at > mark" would return the same first page on
  // every sync and the rest would never go up.
  let newest = mark;
  let after: { updated_at: number; id: string } | null = null;
  for (;;) {
    const rows: DqAnnotation[] = await DB.annotationsForSync(deviceId, since, ANNOTATION_PUSH_PAGE, after);
    if (!rows.length) break;
    await upsertChunked('data_annotations', rows.map((a) => annotationRow(a, ownerId)), 'owner_id,id');
    newest = rows.reduce((m, a) => Math.max(m, a.updated_at), newest);
    const last = rows[rows.length - 1];
    after = { updated_at: last.updated_at, id: last.id };
    if (rows.length < ANNOTATION_PUSH_PAGE) break;
  }
  if (newest > mark) await DB.setSyncWatermark('annotations', deviceId, newest);
}

/** Rows per annotationsForSync page in one push. */
export const ANNOTATION_PUSH_PAGE = 5000;

/** One annotation as the mirror stores it: every column, params as JSON (jsonb). */
export const annotationRow = (a: DqAnnotation, ownerId: string): Row => ({
  owner_id: ownerId, id: a.id, device_id: a.device_id, kind: a.kind,
  from_s: a.from_s, to_s: a.to_s, source: a.source,
  detector: a.detector, detector_version: a.detector_version, params: a.params,
  note: a.note, retracted_at: a.retracted_at, created_at: a.created_at, updated_at: a.updated_at,
});

/**
 * Hand-taken battery-case temperatures (B4.3). Only rows this phone wrote
 * since they last went up are sent (pushed_at), never a row restored from the
 * cloud, and the cloud keeps the newer updated_at (guard_temp_reference_update)
 * - so a phone holding a stale copy cannot overwrite a correction another
 * phone made: it does not re-send it, and would lose if it did.
 */
async function pushTempReferences(ownerId: string, deviceId: string): Promise<void> {
  const refs = await DB.tempReferencesForSync(deviceId);
  if (!refs.length) return;
  await upsertChunked('temp_references', refs.map((r) => tempReferenceRow(r, ownerId)), 'owner_id,device_id,epoch_s');
  await DB.markTempReferencesPushed(refs);
}

export const tempReferenceRow = (r: DB.TempReference, ownerId: string): Row => ({
  owner_id: ownerId, device_id: r.device_id, epoch_s: r.epoch_s,
  case_c: r.case_c, method: r.method, note: r.note, updated_at: r.updated_at ?? 0,
});

/**
 * ⚠️ RAW SAMPLES GO UP TOO, BUT ONLY A WINDOW. The original reasoning - half
 * a million rows a year, and the long-range charts read the rollups - is still
 * right for the charts and wrong for the case it did not consider: the
 * minute-by-minute log around a crank, which is what an engineer actually
 * inspects. So the last 30 days are mirrored and the cloud table is
 * documented as a window store, not an archive.
 */
async function pushSamples(ownerId: string, deviceId: string): Promise<number> {
  // ⚠️ PAST THE MARK MINUS SAMPLE_PUSH_OVERLAP_S, NEVER BELOW THE 30-DAY
  // FLOOR. The whole window went up on every push - 95.6 MB/day against 1.1 MB
  // of new rows (W2-125). The overlap is the one path that can insert a row
  // below the mark after it was set, the reboot refetch, plus an hour; see
  // syncWindows.ts, and the test that pins it against REBOOT_LOOKBACK_S.
  const floor = Math.floor(Date.now() / 1000) - SAMPLE_PUSH_FLOOR_S;
  const mark = await DB.syncWatermark('samples', deviceId);
  const samples = await DB.listSamples(deviceId, pushSince(mark, SAMPLE_PUSH_OVERLAP_S, floor));
  const sent = await upsertChunked('samples', samples.map((sm) => sampleRow(sm, deviceId, ownerId)), 'owner_id,device_id,epoch_s');
  // ⚠️ RECORDED SO THE PRUNE CANNOT OUTRUN THE UPLOAD. rollupAndPrune deletes
  // raw samples after a fortnight whether or not they ever reached the
  // mirror, so a phone offline for two weeks lost full-resolution data
  // permanently - from the phone AND the cloud, since the cloud never had it.
  // Only the hourly rollup survived. The mark is the newest epoch SENT, and it
  // does two jobs: it tells the pruner what is safe to drop, and it is where
  // the next push starts (less the overlap). Both need "sent", not "now" - a
  // mark at wall-clock time would let the pruner delete an hour the board had
  // not even reported yet.
  if (samples.length) {
    await DB.setSyncWatermark('samples', deviceId,
      samples.reduce((m, sm) => Math.max(m, sm.epoch_s), 0));
  }
  return sent;
}

/** temp_c null is "no sensor" on 0.28 and stays null; 0 would be a reading. */
export const sampleRow = (sm: DB.SampleRow, deviceId: string, ownerId: string): Row => ({
  owner_id: ownerId, device_id: deviceId, epoch_s: sm.epoch_s,
  volts: sm.volts, amps: sm.amps, temp_c: sm.temp_c, soc: sm.soc,
});

/** Rollups stay: they are what the long-range charts read. */
async function pushRollups(ownerId: string, deviceId: string): Promise<number> {
  const rollMark = await DB.syncWatermark('rollups', deviceId);
  const rollups = await DB.listRollups(deviceId, rollMark);
  const sent = await upsertChunked('sample_rollups', rollups.map((r) => rollupRow(r, deviceId, ownerId)), 'owner_id,device_id,hour_s');
  if (rollups.length) {
    // Minus one hour: the newest rollup bucket is still being filled, so
    // excluding it on the next run would freeze it at its partial value.
    await DB.setSyncWatermark('rollups', deviceId,
      Math.max(0, rollups.reduce((m, r) => Math.max(m, r.hour_s), rollMark) - 3600));
  }
  return sent;
}

/**
 * ⚠️ n IS THE SAMPLE COUNT AND `1` WOULD BE A LIE - every mirrored rollup
 * would claim it summarised a single reading, so anything that weights by n
 * (a fleet average, a re-aggregation into daily buckets) treats an hour of
 * data as one sample. The previous fix sent null instead, on the reasoning
 * that "not recorded" is at least true. It is - but the column is `n int NOT
 * NULL`, so Postgres refused EVERY rollup and the mirror got nothing. Neither
 * was necessary: the local column is NOT NULL too and has held the real count
 * all along; listRollups just never selected it.
 */
export const rollupRow = (r: DB.RollupRow, deviceId: string, ownerId: string): Row => ({
  owner_id: ownerId, device_id: deviceId, hour_s: r.hour_s,
  v_min: r.v_min, v_max: r.v_max, v_avg: r.v_avg,
  a_min: r.a_min, a_max: r.a_max, a_avg: r.a_avg,
  temp_avg: r.temp_avg, soc_avg: r.soc_avg, n: r.n,
});

/* ------------------------------------------------------------------------ */

/**
 * One sync attempt. Returns the raw failures alongside the result so
 * syncToCloud can tell a JWT expiry (worth refreshing and retrying the whole
 * pass once) from every other failure (worth reporting, not retrying here -
 * withRetry inside upsertChunked already handles the transport-blip case).
 */
async function syncOnce(): Promise<{ result: SyncResult; failures: string[] }> {
  const empty: SyncResult['pushed'] = { vehicles: 0, batteries: 0, cranks: 0, rollups: 0, alerts: 0,
                                        waveforms: 0, samples: 0, ocv: 0 };

  if (!isCloudConfigured()) {
    return { result: { pushed: empty, pulled: NOTHING_PULLED, skipped: SKIP_NOT_CONFIGURED }, failures: [] };
  }
  const ownerId = await ensureSession();
  if (!ownerId) {
    return { result: { pushed: empty, pulled: NOTHING_PULLED, skipped: SKIP_NO_SESSION }, failures: [] };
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
  const failures: string[] = [];
  const tombstones = await DB.pendingTombstones();
  for (const vid of tombstones) {
    try {
      const { error } = await sb.from('vehicles')
        .update({ deleted_at: Math.floor(Date.now() / 1000) }).eq('id', vid);
      if (error) throw new Error(error.message);
      // Only forget a deletion after acceptance. Include refusals in the
      // same failure list as uploads so JWT expiry gets the bounded retry,
      // and a permanent refusal cannot masquerade as a successful sync.
      await DB.clearTombstone(vid);
    } catch (e: any) {
      failures.push(`vehicle deletion: ${e?.message ?? String(e)}`);
    }
  }

  // ⚠️ E46: THE CLOUD'S VEHICLE AND BATTERY ROWS ARE READ BEFORE ANYTHING IS PUSHED, and what is never an edit is
  // adopted from them now (adoptCloudMeta): a removal, a NULL provenance column, an earlier created_at or archive
  // stamp, a board's earlier pairing time. Three small reads (vehicle, battery and board lists). A failed read changes nothing here; the pull adopts the same after the push.
  try {
    await adoptCloudMeta(await fetchCloudMeta(sb));
  } catch { /* the pull below adopts them */ }

  /* ------------------------------ push ------------------------------ */

  // ⚠️ listAllVehicles, NOT listVehicles. The active list excludes archived
  // ones, so pushing that would never tell the cloud a vehicle was archived -
  // and the next pull, seeing it still active up there, would un-archive it on
  // this phone. An archive that undoes itself on the next sync is worse than
  // no archive, because the user believes it worked.
  const vehicles = await DB.listAllVehicles();
  // Only real boards. The simulator's rows and any ghost row stay local.
  const devices = pushableDevices(await DB.listDevices());
  const pushable = new Set(devices.map((d) => d.device_id));
  let pushedVehicles = 0;
  // Asked once per sync, before any push: see accuracySchemaPresent.
  const acc = await accuracySchemaPresent(sb, devices.map((d) => d.device_id));
  // And the E45 visibility columns, by their own probe (visibilitySchemaPresent).
  const vis = await visibilitySchemaPresent(sb, devices.map((d) => d.device_id));

  // ⚠️ THE PER-VEHICLE LOOP BELOW LEARNED THIS LESSON AND THESE NEVER DID.
  // upsertChunked throws, and these were outside every catch in the function -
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
    const vRows = changedRows('vehicles', ownerId);
    pushedVehicles = await upsertChunked('vehicles', vRows.pick(
      vehicles.map((v) => ({
        id: v.id, owner_id: ownerId, name: v.name, make: v.make, model: v.model,
        year: v.year, vin: v.vin, plate: v.plate, color: v.color,
        created_at: v.created_at, updated_at: v.updated_at,
        archived_at: v.archived_at ?? null,
      }))), 'id');
    vRows.commit();
  } catch (e: any) {
    failures.push(e?.message ?? String(e));
  }

  // ⚠️ DEVICES IN THEIR OWN try, AND BEFORE THE ESTIMATOR SERIES. They shared
  // one try with estimator_state, which is the table most likely to be refused
  // by a project whose migrations lag the app (its 0.28 columns) - and one
  // throw there skipped the devices upsert, so the board's identity, pairing
  // and firmware version never reached the mirror because a telemetry table
  // was behind (appA:APP-02).
  try {
    await pushDevices(ownerId, devices, vis);
  } catch (e: any) {
    failures.push(`devices: ${e?.message ?? String(e)}`);
  }

  // One try per device for the three device-keyed series, so a refused group
  // on one board does not stop the others, and the failure is reported once
  // per table rather than once per chunk.
  for (const dev of devices) {
    try {
      await pushEstimatorState(ownerId, dev.device_id, acc);
    } catch (e: any) {
      failures.push(`estimator: ${e?.message ?? String(e)}`);
    }
  }
  for (const dev of devices) {
    try {
      await pushCalibration(ownerId, dev.device_id, acc, vis);
    } catch (e: any) {
      failures.push(`calibration: ${e?.message ?? String(e)}`);
    }
  }
  for (const dev of devices) {
    try {
      await pushLocations(ownerId, dev.device_id);
    } catch (e: any) {
      failures.push(`routes: ${e?.message ?? String(e)}`);
    }
  }
  for (const dev of devices) {
    try {
      await pushLinkEvents(ownerId, dev.device_id);
    } catch (e: any) {
      failures.push(`link events: ${e?.message ?? String(e)}`);
    }
  }
  try {
    await pushAppEvents(ownerId);
  } catch (e: any) {
    failures.push(`problem log: ${e?.message ?? String(e)}`);
  }
  // The two accuracy-batch tables, only on a project that has them, each in
  // its own try: a data-quality row must never cost a measurement its push.
  if (acc) {
    await seedKnownAnnotationsQuietly();
    for (const dev of devices) {
      try {
        await pushAnnotations(ownerId, dev.device_id);
      } catch (e: any) {
        failures.push(`annotations: ${e?.message ?? String(e)}`);
      }
      try {
        await pushTempReferences(ownerId, dev.device_id);
      } catch (e: any) {
        failures.push(`temperature references: ${e?.message ?? String(e)}`);
      }
    }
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
      const bRows = changedRows('batteries', ownerId);
      pushedBatteries += await upsertChunked('batteries', bRows.pick(
        history.map((b) => ({
          id: b.id, owner_id: ownerId, vehicle_id: b.vehicle_id, device_id: b.device_id,
          chemistry: b.chemistry, rated_cca: b.rated_cca, rated_ah: b.rated_ah,
          reserve_capacity_min: b.reserve_capacity_min, group_size: b.group_size,
          brand: b.brand, part_number: b.part_number, barcode_raw: b.barcode_raw,
          date_code: b.date_code, manufactured_at: b.manufactured_at,
          installed_at: b.installed_at,
          // ⚠️ E46: NO removed_at KEY WHILE IT IS NULL, SO NO PUSH CAN REOPEN A BATTERY THE CLOUD HAS REMOVED. Removal
          // is one-way and nothing in the app clears it, so NULL never has to travel: an insert takes the column's
          // NULL default and an update leaves the mirror's stamp (upsertChunked groups rows by key set, as crankRow
          // does with battery_id). With it, a device holding a stale restore's NULL and a newer updated_at - the
          // JS 50 restore on 2026-12-02 - would have set d836d453 back to fitted for every phone; the cloud's
          // sticky-removal trigger (20261120150000) was applied only later that day, and older builds still push NULL.
          // The pull below then adopts the removal here.
          ...(b.removed_at != null ? { removed_at: b.removed_at } : {}),
          baseline_resistance: b.baseline_resistance, baseline_source: b.baseline_source,
          notes: b.notes, created_at: b.created_at, updated_at: b.updated_at,
          // 20261021000000: with the schema, and only when recorded.
          ...(acc ? known({ rated_cca_source: b.rated_cca_source, rating_standard: b.rating_standard }) : {}),
        }))), 'id');
      bRows.commit();

      const device = await DB.getDeviceForVehicle(v.id);
      if (!device || !pushable.has(device.device_id)) continue;
      const id = device.device_id;

      const { sent: crankSent, mark: crankMark } = await pushCranks(ownerId, id, acc);
      pushedCranks += crankSent;
      const { sent: rekeyedSent, inMirror: rekeyedInMirror } = await pushRekeyedCranks(sb, ownerId, id, acc);
      pushedCranks += rekeyedSent;
      // ⚠️ THE TRACES IN THEIR OWN try. A refused or timed-out waveform batch
      // used to skip this vehicle's OCV, samples and rollups too - and with
      // the samples mark then frozen, rollupAndPrune stopped deleting and the
      // local samples table grew without bound (W2-126).
      try {
        pushedWaveforms += await pushWaveforms(sb, ownerId, id, crankMark, rekeyedInMirror);
      } catch (e: any) {
        failures.push(`${v.name} waveforms: ${e?.message ?? String(e)}`);
      }
      pushedOcv += await pushOcv(ownerId, id, acc);
      pushedSamples += await pushSamples(ownerId, id);
      pushedRollups += await pushRollups(ownerId, id);
    } catch (e: any) {
      failures.push(`${v.name}: ${e?.message ?? String(e)}`);
    }
  }

  // Same exposure as the vehicles push above: outside every catch, and ahead
  // of the pull.
  let pushedAlerts = 0;
  try {
    const alerts = await DB.listAlerts(true);
    const aRows = changedRows('alerts', ownerId);
    pushedAlerts = await upsertChunked('alerts', aRows.pick(
      alerts.map((a) => ({
        id: a.id, owner_id: ownerId, vehicle_id: a.vehicle_id, device_id: a.device_id,
        kind: a.kind, severity: a.severity, title: a.title, body: a.body,
        created_at: a.created_at, acknowledged_at: a.acknowledged_at,
        snoozed_until: a.snoozed_until, notified_at: a.notified_at,
        resolved_at: a.resolved_at ?? null,
      }))), 'id');
    aRows.commit();
  } catch (e: any) {
    failures.push(e?.message ?? String(e));
  }

  /* ------------------------------ pull ------------------------------ */
  // Runs even when a vehicle failed above - a push problem must not also
  // prevent a restore, which is the half the user notices.
  let pulled = NOTHING_PULLED;
  try {
    // The pull reads the vehicle and battery rows again: it must see what this sync's push just put there (a board's
    // history is pulled only under a vehicle the cloud holds).
    pulled = await pullEverything(sb, vehicles.map((v) => v.id), acc, vis);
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
    result: {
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
    },
    failures,
  };
}

/**
 * R6 (field data 2026-10-06): three uploads refused "JWT expired" after the
 * app sat in the background (10-04 21:37, 10-05 06:50, 10-06 11:35), plus one
 * "No cloud session" (10-04 10:59) - nothing lost, but late: one item
 * reached the cloud five hours after this refusal.
 *
 * ⚠️ ensureSession() ALREADY PROACTIVELY REFRESHES (supabase.ts, verified
 * against node_modules/@supabase/auth-js: getSession() itself refreshes a
 * token within 90 s of expiry before returning). This is the belt for
 * whatever still slips past that - a request already in flight when the OS
 * suspends the app for backgrounding, for one - every table push and the
 * pull above are already individually caught, so a JWT expiry mid-sync is a
 * `failures` entry, not a thrown exception, and without this the whole pass
 * just reports a confusing partial failure instead of trying again with a
 * fresh token.
 */
export async function syncToCloud(): Promise<SyncResult> {
  const first = await syncOnce();
  if (!first.failures.some(isAuthExpiredFailure)) return first.result;
  // Best-effort: a failed refresh here just means the retry below fails the
  // same way and reports a real error, same as it would have without this.
  try { await supabase()?.auth.refreshSession(); } catch { /* retried below regardless */ }
  return (await syncOnce()).result;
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
