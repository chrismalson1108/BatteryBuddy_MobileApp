/**
 * Local persistence. Every read the UI does goes through here, never through a
 * transport directly — so the app is fully usable with the device out of range,
 * which is the normal case for something bolted to a parked car.
 */

import * as SQLite from 'expo-sqlite';
import { SQL_LIST_OPEN, SQL_FIND_LIVE, SQL_UPSERT_CLOUD, sqlResolveMissing } from './alertSql';
import type { CrankEvent, LogSample, WaveformPoint, RawEstimatorState, DeviceConfig, LastReset } from '../device/contract';
import { Chemistry, measuredRInt } from '../device/contract';
import type { SocState } from '../domain/estimation';
import { shouldRecordOcv } from '../domain/estimation';
import { readRuns, type BoardOcv, type BoardRead, type BoardReadRow } from '../domain/restReadings';
import { CONNECTION_PRAGMAS, MIGRATIONS } from './schema';
import { PLAUSIBLE_EPOCH_FLOOR, MIN_PLAUSIBLE_VOLTS, hourFloor } from '../domain/plausibility';
import { SAMPLE_PUSH_OVERLAP_S, SAMPLE_RETENTION_S } from '../domain/syncWindows';
import { EVALUATED_ALERT_KINDS, RETIRED_ALERT_KINDS } from '../domain/alertKinds';
import { DQ_SOURCES, annotationProblem, expectedAnnotationId, type DqAnnotation } from '../domain/dataQuality';
import { ROUTE_REFUSAL_DETECTOR, ROUTE_REFUSAL_KIND } from '../domain/routeAttribution';
import { REKEY_SEQ_SPAN, boardSeqOf, currentKeyByBoardSeq, isRekeyed, placeCrank, type CrankIdentity } from '../domain/crankKey';

export type Id = string;

export function newId(): Id {
  // RFC-4122-ish v4. Good enough for local rows and stable if mirrored upstream.
  const h = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) s += '-';
    else if (i === 14) s += '4';
    else if (i === 19) s += h[(Math.random() * 4) | 8];
    else s += h[(Math.random() * 16) | 0];
  }
  return s;
}

const nowS = () => Math.floor(Date.now() / 1000);

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
/** The database once open, for the one caller that cannot await: insertAppEventSync. */
let openedDb: SQLite.SQLiteDatabase | null = null;

/** The slice of the connection the migration runner needs - and all it may touch. */
export type MigrationDb = Pick<SQLite.SQLiteDatabase, 'execAsync' | 'getFirstAsync' | 'withTransactionAsync'>;

/**
 * Bring a connection from whatever user_version it is at to MIGRATIONS.length.
 *
 * ⚠️ CONNECTION_PRAGMAS MUST ALREADY HAVE RUN, OUTSIDE THIS AND OUTSIDE ANY
 * TRANSACTION. SQLite refuses a journal-mode change from inside a transaction,
 * so it cannot be the first migration once migrations are atomic - see
 * schema.ts. This is a separate function so __tests__/migrationRunner.test.ts
 * can run it against node:sqlite with an adapter that dies part-way through
 * one entry; removing the transaction below used to change nothing any test
 * could see.
 */
export async function runMigrations(d: MigrationDb): Promise<void> {
  const row = await d.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const from = row?.user_version ?? 0;
  // ⚠️ RECORD EACH MIGRATION AS IT SUCCEEDS, NOT ALL OF THEM AT THE END.
  // user_version was written once after the loop, so an interruption
  // part-way - a crash, a kill, a device out of storage - left it at the
  // OLD value with some migrations already applied. The next launch then
  // re-runs them, and an `ALTER TABLE ... ADD COLUMN` that already
  // succeeded fails with "duplicate column name". That throws out of db(),
  // every call awaits the same rejected promise, and the app cannot open
  // its database again - permanently, with no way back except deleting it.
  // Stamping per step makes a partial run resume instead of repeat.
  // ⚠️ AND RUN EACH ONE ATOMICALLY, because per-step stamping only protects
  // BETWEEN migrations and not WITHIN one. v13 is six `ALTER TABLE ... ADD
  // COLUMN` statements in a single entry: fail after the third - storage
  // full, the app killed, anything - and user_version is never stamped, so
  // the next launch replays the whole entry, hits "duplicate column name"
  // on the first three, and throws out of db(). Every later call then
  // awaits the same rejected promise and the database can never be opened
  // again, which is precisely the permanent failure the note above
  // describes. SQLite DDL is transactional, so wrapping makes a partial
  // run roll back and the retry clean.
  for (let v = from; v < MIGRATIONS.length; v++) {
    // Its own handle, not inTransaction: this runs inside db(), before
    // anything else can hold the connection.
    await d.withTransactionAsync(async () => {
      await d.execAsync(MIGRATIONS[v]);
      await d.execAsync(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

export function db(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const d = await SQLite.openDatabaseAsync('batterybuddy.db');
      // ⚠️ BEFORE THE MIGRATION LOOP, AND OUTSIDE ANY TRANSACTION. See
      // CONNECTION_PRAGMAS: SQLite refuses a journal-mode change from inside a
      // transaction, so this cannot be the first migration once migrations are
      // atomic.
      await d.execAsync(CONNECTION_PRAGMAS);
      await runMigrations(d);
      openedDb = d;
      return d;
    })().catch((e) => {
      // ⚠️ FORGET A FAILED OPEN, OR IT IS FAILED FOR EVER. The rejected promise
      // stayed cached, every later call awaited it, and the app showed a blank
      // fleet with no error and no way back but a reinstall - for a transient
      // cause (storage pressure, a locked file) as much as a real one. Clearing
      // it lets the next call retry; the store surfaces the message and offers
      // the retry.
      dbPromise = null;
      throw e;
    });
  }
  return dbPromise;
}

/* ------------------------------- vehicles ------------------------------ */

export interface VehicleRow {
  id: Id; name: string; make: string | null; model: string | null; year: number | null;
  vin: string | null; plate: string | null; color: string | null;
  created_at: number; updated_at: number;
  /** Set when the user archives it. The measurements are never touched. */
  archived_at?: number | null;
  /** The vehicle this one's records now show under (OPEN_WORK E16). The cloud's to set; no phone writes it. */
  merged_into?: Id | null;
  /**
   * ⚠️ THE CLOUD HAS THIS COLUMN AND THE LOCAL TABLE DOES NOT, so it is
   * optional and reads undefined on this phone. A delete is hard locally and
   * soft in Supabase, which is why two of the mirror's vehicles carry it while
   * no local row ever does. It is declared here because connectOrder filters
   * on it: if a pull ever re-inserts a soft-deleted vehicle - see OPEN_WORK
   * item 6, "the wipe leaves ghost vehicles" - its board would otherwise go
   * straight back into the auto-connect queue as a guaranteed 12 s miss.
   */
  deleted_at?: number | null;
}

/**
 * The active fleet. Archived vehicles are excluded here and nowhere else — the
 * measurements behind them are keyed by device_id and stay fully readable, so
 * a chart or an export that reaches for them by device still finds everything.
 */
export async function listVehicles(): Promise<VehicleRow[]> {
  return (await db()).getAllAsync<VehicleRow>(
    'SELECT * FROM vehicles WHERE archived_at IS NULL AND merged_into IS NULL ORDER BY created_at ASC'
  );
}

/** Active and archived together, for sync and for anything that must see all. */
export async function listAllVehicles(): Promise<VehicleRow[]> {
  return (await db()).getAllAsync<VehicleRow>('SELECT * FROM vehicles ORDER BY created_at ASC');
}

export async function getVehicle(id: Id): Promise<VehicleRow | null> {
  return (await db()).getFirstAsync<VehicleRow>('SELECT * FROM vehicles WHERE id = ?', [id]);
}

/**
 * ⚠️ E46: created_at, updated_at AND archived_at ARE TAKEN FROM THE ROW WHEN IT CARRIES THEM, as createBattery does
 * (E45). The cloud restore created every vehicle with THIS phone's clock and then archived the archived ones with it
 * too, and the next push sent all three back: on 2026-12-02 a fresh install rewrote the created_at, updated_at and
 * archived_at of all 8 of Chris's vehicles to the minute it signed in. archived_at is not only a label - it is a
 * route-attribution boundary (domain/routeAttribution.ts). A vehicle made on this phone passes none and is stamped now.
 */
export async function createVehicle(v: Partial<VehicleRow> & { name: string }): Promise<Id> {
  const id = v.id ?? newId();
  const t = nowS();
  const stamp = (x: number | null | undefined) => (x != null && Number.isFinite(x) ? x : null);
  await (await db()).runAsync(
    `INSERT INTO vehicles (id,name,make,model,year,vin,plate,color,created_at,updated_at,archived_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [id, v.name, v.make ?? null, v.model ?? null, v.year ?? null, v.vin ?? null, v.plate ?? null, v.color ?? null,
     stamp(v.created_at) ?? t, stamp(v.updated_at) ?? t, stamp(v.archived_at)]
  );
  return id;
}

/**
 * E46: the cloud's timestamps for a vehicle this phone already holds. created_at only ever moves EARLIER - the
 * earliest stamp any device holds is the creation, a later one is some restore's clock - so a device that kept the
 * original is never handed a restore's stamp, and one holding a restore's stamp is repaired by the row that kept the
 * original. updated_at is not touched. True when a column changed.
 *
 * ⚠️ archived_at: WHEN BOTH COPIES ARE ARCHIVED, THE EARLIER STAMP IS KEPT, WHATEVER `archivedAt` SAYS. A newer edit
 * changes only the archive STATE (archived <-> not, with the edit's own stamp when it archives). Taking a newer row's
 * stamp as-is spread a stale restore's clock: a JS 50 first session set created_at = updated_at = archived_at = its
 * clock on every vehicle, every E46 phone adopted that archive stamp (the cloud row was "newer") and pushed it back,
 * and nothing moved it again because updated_at was equal from then on - it also undid the one-off repair. The same
 * rule as the server guard trg_keep_earliest_vehicle_stamps (20261202210000, applied 2026-12-02). The cost: a vehicle
 * archived, un-archived and re-archived on
 * another phone keeps the first archive stamp on a phone that never saw the un-archive; the server guard has the
 * same limit, and a restore's clock reaching every phone is the commoner and worse case.
 */
export async function adoptVehicleTimestamps(
  id: Id, cloud: { created_at?: number | null; archived_at?: number | null }, opts: { archivedAt: boolean },
): Promise<boolean> {
  const created = cloud.created_at != null && Number.isFinite(cloud.created_at) ? cloud.created_at : null;
  const archived = cloud.archived_at != null && Number.isFinite(cloud.archived_at) ? cloud.archived_at : null;
  const withArchive = opts.archivedAt ? 1 : 0;
  const res = await (await db()).runAsync(
    `UPDATE vehicles SET
       created_at  = CASE WHEN ? IS NOT NULL AND ? < created_at THEN ? ELSE created_at END,
       archived_at = CASE WHEN archived_at IS NOT NULL AND ? IS NOT NULL THEN MIN(archived_at, ?)
                          WHEN ? = 1 THEN ? ELSE archived_at END
     WHERE id = ?
       AND ((? IS NOT NULL AND ? < created_at)
         OR (archived_at IS NOT NULL AND ? IS NOT NULL AND ? < archived_at)
         OR (? = 1 AND (archived_at IS NULL) <> (? IS NULL)))`,
    [created, created, created, archived, archived, withArchive, archived, id,
     created, created, archived, archived, withArchive, archived]);
  return (res.changes ?? 0) > 0;
}

export async function updateVehicle(id: Id, patch: Partial<VehicleRow>): Promise<void> {
  const cols = ['name', 'make', 'model', 'year', 'vin', 'plate', 'color'].filter((k) => k in patch);
  if (!cols.length) return;
  await (await db()).runAsync(
    `UPDATE vehicles SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    [...cols.map((c) => (patch as any)[c] ?? null), nowS(), id]
  );
}

/**
 * ⚠️ THIS LEAVES THE MEASUREMENTS BEHIND — use deleteVehicleDeep unless you
 * specifically want that. batteries and alerts cascade, but devices.vehicle_id
 * is ON DELETE SET NULL and every crank, waveform and sample is keyed by
 * device_id, so deleting the vehicle orphans the device and keeps all of its
 * data. Kept because replaceBattery-style flows rely on the soft behaviour.
 */
export async function deleteVehicle(id: Id): Promise<void> {
  await (await db()).runAsync('DELETE FROM vehicles WHERE id = ?', [id]);
}

/**
 * Remove a vehicle and everything measured through it.
 *
 * Returns what was destroyed so the caller can say so before doing it — "this
 * will delete 14 crank events and 9,000 readings" is a materially different
 * prompt from "delete this vehicle?", and the cranks are the only data here
 * that cannot be re-collected.
 */
export async function vehicleDeletionImpact(
  id: Id,
): Promise<{ cranks: number; samples: number; waveforms: number; deviceId: string | null }> {
  const d = await db();
  const dev = await getDeviceForVehicle(id);
  if (!dev) return { cranks: 0, samples: 0, waveforms: 0, deviceId: null };
  const one = async (sql: string) =>
    (await d.getFirstAsync<{ n: number }>(sql, [dev.device_id]))?.n ?? 0;
  return {
    cranks: await one('SELECT COUNT(*) n FROM crank_events WHERE device_id = ?'),
    samples: await one('SELECT COUNT(*) n FROM samples WHERE device_id = ?'),
    waveforms: await one('SELECT COUNT(*) n FROM waveforms WHERE device_id = ?'),
    deviceId: dev.device_id,
  };
}

/**
 * Archive a vehicle. Nothing is deleted.
 *
 * ⚠️ THIS REPLACES deleteVehicleDeep FOR EVERY USER-FACING PATH. That function
 * removed the vehicle AND seven tables of measurements keyed to its monitor -
 * waveforms, cranks, samples, rollups, soc_state, ocv_readings - which on a
 * project that exists to validate an algorithm against recorded data is the
 * most destructive thing the app could do, behind a button labelled Delete.
 *
 * Archiving touches ONE row. Every measurement is keyed by device_id and is
 * left exactly where it is, so the history outlives the vehicle, the battery
 * and the pairing: re-pair the same monitor later and its record is intact.
 */
/**
 * Set a row's updated_at to the time it was edited on the phone that made the edit (the pulled row's own
 * stamp). ⚠️ A PULL MUST NOT RE-STAMP (Chris, 2026-10-22): updateVehicle / updateBattery / archive stamp
 * NOW, so a pulled edit came out newer here than in the cloud, was pushed back, and the other phone then
 * did the same - one hop per sync for ever, and every hop repainted the fleet on both phones.
 */
export async function stampUpdatedAt(table: 'vehicles' | 'batteries', id: Id, updatedAt: number): Promise<void> {
  await (await db()).runAsync(`UPDATE ${table} SET updated_at = ? WHERE id = ?`, [updatedAt, id]);
}

export async function archiveVehicle(id: Id): Promise<void> {
  await (await db()).runAsync(
    'UPDATE vehicles SET archived_at = ?, updated_at = ? WHERE id = ?',
    [nowS(), nowS(), id]
  );
}

export async function unarchiveVehicle(id: Id): Promise<void> {
  await (await db()).runAsync(
    'UPDATE vehicles SET archived_at = NULL, updated_at = ? WHERE id = ?',
    [nowS(), id]
  );
}

export async function listArchivedVehicles(): Promise<VehicleRow[]> {
  return (await db()).getAllAsync<VehicleRow>(
    'SELECT * FROM vehicles WHERE archived_at IS NOT NULL AND merged_into IS NULL ORDER BY archived_at DESC'
  );
}

/**
 * ⚠️ NOT REACHABLE FROM THE UI ANY MORE, AND IT MUST STAY THAT WAY. Kept only
 * for removeDemoData, which matches on transport='sim' and therefore cannot
 * touch a real measurement. If you are about to call this from a screen, you
 * want archiveVehicle.
 */
/**
 * Every transaction goes through here, one at a time.
 *
 * ⚠️ expo-sqlite's withTransactionAsync IS NOT EXCLUSIVE. It runs BEGIN on the
 * one shared connection and awaits the callback, so a second
 * withTransactionAsync started meanwhile - the board download (insertSamples,
 * insertCranks) racing the cloud restore (insertCloudEstimatorStates, the OCV
 * pull) - issues its own BEGIN inside the first and fails with "cannot start a
 * transaction within a transaction", and the first's error path then fails
 * with "cannot rollback - no transaction is active". Both were in the field on
 * 2026-10-02 (JS 42, Chris's phone, 03:44 UTC): a board sync and a restore
 * failed together. Queueing them costs nothing that matters - each is a batch
 * insert of milliseconds - and a transaction body must never call another
 * transactional function, or it waits on itself.
 */
let txTail: Promise<void> = Promise.resolve();
export async function inTransaction(fn: () => Promise<void>): Promise<void> {
  const d = await db();
  const run = txTail.then(() => d.withTransactionAsync(fn));
  txTail = run.then(() => undefined, () => undefined);
  return run;
}

export async function deleteVehicleDeep(id: Id): Promise<void> {
  const d = await db();
  const dev = await getDeviceForVehicle(id);
  await inTransaction(async () => {
    if (dev) {
      // Ordered children-first. There are no ON DELETE CASCADE paths from
      // devices to these - they are joined by device_id, which is not a foreign
      // key - so nothing removes them implicitly.
      await d.runAsync('DELETE FROM waveforms WHERE device_id = ?', [dev.device_id]);
      await d.runAsync('DELETE FROM crank_events WHERE device_id = ?', [dev.device_id]);
      await d.runAsync('DELETE FROM samples WHERE device_id = ?', [dev.device_id]);
      await d.runAsync('DELETE FROM sample_rollups WHERE device_id = ?', [dev.device_id]);
      await d.runAsync('DELETE FROM soc_state WHERE device_id = ?', [dev.device_id]);
      // ⚠️ ocv_readings AND sync_state ARE DEVICE-KEYED TOO. Neither has a
      // foreign key, so nothing removes them implicitly - and leaving them
      // means the NEXT vehicle paired to this monitor inherits the previous
      // battery's resting-voltage history, and its sync watermarks, so the
      // cloud is never told about the new one's early cranks.
      await d.runAsync('DELETE FROM ocv_readings WHERE device_id = ?', [dev.device_id]);
      await d.runAsync('DELETE FROM sync_state WHERE device_id = ?', [dev.device_id]);
      await d.runAsync('DELETE FROM devices WHERE device_id = ?', [dev.device_id]);
    }
    await d.runAsync('DELETE FROM alerts WHERE vehicle_id = ?', [id]);
    await d.runAsync('DELETE FROM batteries WHERE vehicle_id = ?', [id]);
    await d.runAsync('DELETE FROM vehicles WHERE id = ?', [id]);
  });
}

/** Unpair a monitor but keep the vehicle and its history. */
export async function unpairDevice(deviceId: string): Promise<void> {
  await (await db()).runAsync(
    'UPDATE devices SET vehicle_id = NULL, peripheral_id = NULL WHERE device_id = ?', [deviceId]);
}

/* -------------------------------- devices ------------------------------ */

export interface DeviceRow {
  device_id: string; vehicle_id: Id | null; label: string | null;
  firmware: string | null; hardware: string | null; transport: string;
  peripheral_id: string | null; last_seen_at: number | null;
  clock_epoch_s: number | null; clock_uptime_ms: number | null;
  free_heap: number | null; last_error_code: number | null; created_at: number;
  zeroed: number | null;
  /**
   * v25, firmware 0.47.0+ Status bytes 4-15 (OPEN_WORK E45 F2). The `cal temp`
   * trim in degC (ADDED to every temperature the board reports), the largest
   * free heap block and the free-heap low-water mark, from the latest Status
   * read. NULL = not reported. Optional so row literals from before v25 type-check.
   */
  temp_trim_c?: number | null; largest_free_block?: number | null; min_free_heap?: number | null;
  /** Set when this board was swapped out. It keeps its vehicle_id — see schema v11. */
  replaced_at: number | null;
  /**
   * The last RawState frame this phone could not decode, or null. A board
   * newer than the app - the opposite fault from "characteristic absent",
   * which is what it used to be reported as. LOCAL ONLY; for diagnostics.
   */
  last_raw_state_error: string | null;
}

/** What upsertDevice will write. Everything else on DeviceRow is set by its own function. */
export type DeviceUpsert = { device_id: string } & Partial<Pick<DeviceRow,
  'vehicle_id' | 'label' | 'firmware' | 'hardware' | 'transport' | 'peripheral_id' | 'last_seen_at'
  | 'clock_epoch_s' | 'clock_uptime_ms' | 'free_heap' | 'last_error_code' | 'zeroed'
  | 'temp_trim_c' | 'largest_free_block' | 'min_free_heap' | 'created_at'>>;

/**
 * ⚠️ THE HEALTH COLUMNS ARE WRITTEN, AND NEVER ERASED BY OMISSION. The cloud
 * pull has always passed clock_epoch_s, clock_uptime_ms, free_heap and
 * last_error_code here, and the INSERT never named them - so a restore onto a
 * fresh phone silently dropped what the board had said about itself. Every
 * column that is an OBSERVATION is COALESCE(excluded.x, devices.x): a caller
 * that does not mention it (the sync's "our copy is newer, adopt the pairing
 * facts only" branch, the post-sync last_seen_at touch) leaves it alone, and
 * a caller that passes null means "I have nothing newer", not "forget it".
 * transport and last_seen_at are the two exceptions: both are facts about THIS
 * connection and always current.
 *
 * ⚠️ E46: created_at IS THE CLOUD ROW'S WHEN THE PULL PASSES IT, AND ONLY EVER MOVES EARLIER. A restore stamped
 * every board with the restoring phone's clock and the devices push (which sends created_at on every sync) wrote it
 * back over the mirror's; the earliest stamp is the pairing. A caller that passes none stamps now on an insert and
 * leaves an existing row's alone (now is never earlier).
 */
export async function upsertDevice(d: DeviceUpsert): Promise<void> {
  const t = nowS();
  await (await db()).runAsync(
    `INSERT INTO devices (device_id,vehicle_id,label,firmware,hardware,transport,peripheral_id,last_seen_at,
                          clock_epoch_s,clock_uptime_ms,free_heap,last_error_code,zeroed,created_at,
                          temp_trim_c,largest_free_block,min_free_heap)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(device_id) DO UPDATE SET
       vehicle_id      = COALESCE(excluded.vehicle_id, devices.vehicle_id),
       label           = COALESCE(excluded.label, devices.label),
       firmware        = COALESCE(excluded.firmware, devices.firmware),
       hardware        = COALESCE(excluded.hardware, devices.hardware),
       transport       = excluded.transport,
       peripheral_id   = COALESCE(excluded.peripheral_id, devices.peripheral_id),
       last_seen_at    = excluded.last_seen_at,
       clock_epoch_s   = COALESCE(excluded.clock_epoch_s, devices.clock_epoch_s),
       clock_uptime_ms = COALESCE(excluded.clock_uptime_ms, devices.clock_uptime_ms),
       free_heap       = COALESCE(excluded.free_heap, devices.free_heap),
       last_error_code = COALESCE(excluded.last_error_code, devices.last_error_code),
       zeroed          = COALESCE(excluded.zeroed, devices.zeroed),
       temp_trim_c        = COALESCE(excluded.temp_trim_c, devices.temp_trim_c),
       largest_free_block = COALESCE(excluded.largest_free_block, devices.largest_free_block),
       min_free_heap      = COALESCE(excluded.min_free_heap, devices.min_free_heap),
       created_at         = MIN(COALESCE(devices.created_at, excluded.created_at), excluded.created_at)`,
    [d.device_id, d.vehicle_id ?? null, d.label ?? null, d.firmware ?? null, d.hardware ?? null,
     d.transport ?? 'ble', d.peripheral_id ?? null, d.last_seen_at ?? t,
     d.clock_epoch_s ?? null, d.clock_uptime_ms ?? null, d.free_heap ?? null,
     d.last_error_code ?? null, d.zeroed ?? null,
     d.created_at != null && Number.isFinite(d.created_at) ? d.created_at : t,
     d.temp_trim_c ?? null, d.largest_free_block ?? null, d.min_free_heap ?? null]
  );
}

export async function listDevices(): Promise<DeviceRow[]> {
  return (await db()).getAllAsync<DeviceRow>('SELECT * FROM devices ORDER BY created_at ASC');
}

/**
 * The firmware this phone last recorded for a board, or null. Stamped on the
 * v22 provenance columns (ocv_readings.firmware, estimator_state.firmware) at
 * write time, so a reading can later be split by the code that produced it.
 */
export async function currentFirmware(deviceId: string): Promise<string | null> {
  const r = await (await db()).getFirstAsync<{ firmware: string | null }>(
    'SELECT firmware FROM devices WHERE device_id = ?', [deviceId]);
  return r?.firmware ?? null;
}

/**
 * The ACTIVE vehicle currently holding this monitor, if any.
 *
 * ⚠️ A MONITOR IS BOLTED TO ONE VEHICLE, AND THE DATA MODEL ASSUMES IT. Crank
 * events, waveforms, samples and OCV readings are all keyed by device_id, NOT
 * by vehicle - so pairing one board to a second car does not merely look odd,
 * it merges two batteries' histories under one key. The second vehicle would
 * inherit the first's cranks, and baselineFromCranks would anchor its lifetime
 * health on a battery that was never in it.
 *
 * Archived vehicles are excluded: archiving is how you retire a car and free
 * its monitor for the next one.
 */
export async function activeVehicleForDevice(deviceId: string): Promise<VehicleRow | null> {
  // A RETIRED board is not on a vehicle any more for pairing purposes, even
  // though it keeps vehicle_id so its measurements stay with the car. Without
  // `replaced_at is null` here, swapping a monitor out would permanently bar it
  // from ever being used again — pairingConflict would report the vehicle it
  // was retired from as still owning it.
  return (await db()).getFirstAsync<VehicleRow>(
    `SELECT v.* FROM vehicles v
       JOIN devices d ON d.vehicle_id = v.id
      WHERE d.device_id = ? AND v.archived_at IS NULL AND v.merged_into IS NULL AND d.replaced_at IS NULL
      LIMIT 1`,
    [deviceId]);
}

/**
 * Retire the board currently on this vehicle, so a replacement can take over.
 *
 * ⚠️ IT DOES NOT TOUCH crank_events, AND THAT IS DELIBERATE. Re-stamping the
 * old board's measurements onto the new device id would make the health history
 * look continuous across a change of instrument — and two boards do not agree:
 * anything before firmware 0.14.0 reads 2.00 % high, which is 250 mV at 12.6 V
 * and a quarter of the state-of-charge range. A visible gap is honest; a smooth
 * line made of two different rulers is not.
 *
 * The battery keeps its baseline_resistance, so SoH on the new board is still
 * measured against the same "when new" anchor.
 */
export async function retireDevice(deviceId: string, at = nowS()): Promise<void> {
  await (await db()).runAsync(
    'UPDATE devices SET replaced_at = ?, peripheral_id = NULL WHERE device_id = ? AND replaced_at IS NULL',
    [at, deviceId]);
}

/**
 * Can this monitor be paired to this vehicle? Returns the blocking vehicle, or
 * null when the pairing is fine.
 */
export async function pairingConflict(deviceId: string, vehicleId: Id): Promise<VehicleRow | null> {
  const owner = await activeVehicleForDevice(deviceId);
  return owner && owner.id !== vehicleId ? owner : null;
}

/**
 * The board this vehicle's own battery recorded on, when that board has since been paired to another vehicle.
 *
 * ⚠️ A RE-PAIR MOVES devices.vehicle_id, AND THAT IS THE ONLY LINK THE SCREENS FOLLOWED. Every measurement hangs off
 * device_id, and this vehicle's cranks are still marked with its battery, so nothing is lost; but with no board row
 * pointing here the vehicle read as empty. Found on Lukesmobile (Chris, 2026-11-04): 105 starts and 100 traces in the
 * database, nothing on screen after a restore, because its board had gone on to another vehicle on 10-23. Archiving
 * had nothing to do with it; a restore only made the empty vehicle visible.
 *
 * ⚠️ FOR READING ONLY, SO NOT getDeviceForVehicle. That one answers "which board is on this vehicle", and auto-connect,
 * the alert pass and the crank attribution all act on it. The board is on the other vehicle now, and handing it to this
 * one would connect to it under the wrong car and raise its alerts here. A retired board is not this case: it keeps
 * vehicle_id, and the screen says what a replacement resets. No starts on this battery, nothing to show: null.
 */
export interface MovedBoard { device: DeviceRow; movedToName: string | null; lastCrankS: number }

export async function movedBoardForVehicle(vehicleId: Id): Promise<MovedBoard | null> {
  const battery = await currentBattery(vehicleId);
  if (!battery) return null;
  const d = await db();
  // The starts themselves say which board, not batteries.device_id, which a battery commissioned before it existed lacks.
  // The board with the most of them, so one stray start from another board cannot hide the rest.
  const last = await d.getFirstAsync<{ device_id: string; s: number | null }>(
    'SELECT device_id, MAX(epoch_s) AS s FROM crank_events WHERE battery_id = ? GROUP BY device_id ORDER BY COUNT(*) DESC, s DESC LIMIT 1',
    [battery.id]);
  if (!last || last.s == null) return null;
  const device = await d.getFirstAsync<DeviceRow>(
    'SELECT * FROM devices WHERE device_id = ? AND replaced_at IS NULL AND (vehicle_id IS NULL OR vehicle_id <> ?)',
    [last.device_id, vehicleId]);
  if (!device) return null;
  const to = device.vehicle_id
    ? await d.getFirstAsync<{ name: string }>('SELECT name FROM vehicles WHERE id = ?', [device.vehicle_id])
    : null;
  return { device, movedToName: to?.name ?? null, lastCrankS: last.s };
}

/** True when this changed what the phone held. */
export async function setVehicleMergedInto(vehicleId: Id, mergedInto: Id | null): Promise<boolean> {
  // No updated_at bump: this is the cloud's value arriving, not an edit for this phone to push back.
  const res = await (await db()).runAsync('UPDATE vehicles SET merged_into = ? WHERE id = ? AND merged_into IS NOT ?',
    [mergedInto, vehicleId, mergedInto]);
  return res.changes > 0;
}

/** Changes when a sync adds rows a board's marks and series are read from: its log, hourly rollups and rested readings. */
export async function boardEvidenceStamp(deviceId: string): Promise<string> {
  const r = await (await db()).getFirstAsync<{ s: number; r: number; o: number }>(
    `SELECT (SELECT COUNT(*) FROM samples WHERE device_id = ?) AS s,
            (SELECT COUNT(*) FROM sample_rollups WHERE device_id = ?) AS r,
            (SELECT COUNT(*) FROM ocv_readings WHERE device_id = ?) AS o`,
    [deviceId, deviceId, deviceId]);
  return `${r?.s ?? 0}|${r?.r ?? 0}|${r?.o ?? 0}`;
}

/** The vehicles whose records show under this one. */
export async function vehiclesMergedInto(vehicleId: Id): Promise<VehicleRow[]> {
  return (await db()).getAllAsync<VehicleRow>('SELECT * FROM vehicles WHERE merged_into = ?', [vehicleId]);
}

/**
 * A board that recorded the vehicles merged into this one, and on which of their batteries. The starts say which
 * board, as movedBoardForVehicle reads them. untilS bounds its drives and rests: a board now paired to some other
 * vehicle stops at its last start here, since its log runs on under that car. One still paired to a merged vehicle
 * never left this car, so all of its log counts (null), bar what data_annotations exclude.
 */
export interface EarlierBoard {
  deviceId: string; batteryIds: Id[]; chemistry: number; ratedAh: number | null; firstCrankS: number; lastCrankS: number;
  untilS: number | null; zeroed: number | null;
}

export async function earlierBoardsForVehicle(vehicleId: Id): Promise<EarlierBoard[]> {
  const rows = await (await db()).getAllAsync<{
    device_id: string; battery_id: Id; chemistry: number; rated_ah: number | null; first_s: number; last_s: number; zeroed: number | null; on_merged: number;
  }>(
    `SELECT c.device_id, c.battery_id, b.chemistry, b.rated_ah, MIN(c.epoch_s) AS first_s, MAX(c.epoch_s) AS last_s, d.zeroed,
            EXISTS (SELECT 1 FROM vehicles p WHERE p.id = d.vehicle_id AND p.merged_into = v.merged_into) AS on_merged
       FROM vehicles v
       JOIN batteries b ON b.vehicle_id = v.id
       JOIN crank_events c ON c.battery_id = b.id
       LEFT JOIN devices d ON d.device_id = c.device_id
      WHERE v.merged_into = ? AND c.epoch_s IS NOT NULL
      GROUP BY c.device_id, c.battery_id
      ORDER BY last_s DESC`,
    [vehicleId]);
  // Newest battery first, so a board's first row already carries its last start: untilS needs no widening below.
  const out = new Map<string, EarlierBoard>();
  for (const r of rows) {
    const b = out.get(r.device_id);
    if (b) {
      b.batteryIds.push(r.battery_id);
      b.firstCrankS = Math.min(b.firstCrankS, r.first_s);
      b.lastCrankS = Math.max(b.lastCrankS, r.last_s);
    } else {
      out.set(r.device_id, {
        deviceId: r.device_id, batteryIds: [r.battery_id], chemistry: r.chemistry, ratedAh: r.rated_ah,
        firstCrankS: r.first_s, lastCrankS: r.last_s, untilS: r.on_merged ? null : r.last_s, zeroed: r.zeroed,
      });
    }
  }
  return [...out.values()];
}

export async function getDeviceForVehicle(vehicleId: Id): Promise<DeviceRow | null> {
  // ⚠️ ORDER BY, OR THIS RETURNS THE OLDEST MONITOR FOR EVER. LIMIT 1 with no
  // ordering gives SQLite's rowid order, i.e. the first device ever paired to
  // this vehicle. Pairing a replacement writes a second row and nothing unpairs
  // the first, so the app would keep reading a board that is no longer fitted -
  // showing its stale cranks and never syncing the new one.
  // ⚠️ replaced_at IS NULL, not just the newest. The ordering below already
  // preferred the most recently seen board, which works right up until the
  // replacement has not been connected yet: a freshly paired monitor has
  // last_seen_at at pairing time, but so does the dead one from this morning,
  // and created_at only breaks the tie if the rows were written in that order.
  // Retirement is a fact somebody stated; do not re-derive it from timestamps.
  return (await db()).getFirstAsync<DeviceRow>(
    `SELECT * FROM devices WHERE vehicle_id = ? AND replaced_at IS NULL
      ORDER BY last_seen_at DESC NULLS LAST, created_at DESC LIMIT 1`,
    [vehicleId]);
}

/**
 * Record the phone's wall clock against the device's uptime counter. The ESP32
 * has no battery-backed RTC, so this pairing is the only way to date a crank
 * event that was captured while the phone was away.
 */
/**
 * Cache whether this board's current channel has ever been zeroed.
 *
 * ⚠️ NULL MEANS "NOT ASKED", NOT "NO". A board we have never read Config from
 * must not be presented as uncalibrated, and must not be presented as
 * calibrated either - the parked-draw assessment treats unknown the same as
 * unzeroed, because the safe direction is refusing to accuse the car.
 */
export async function setDeviceZeroed(deviceId: string, zeroed: boolean): Promise<void> {
  await (await db()).runAsync('UPDATE devices SET zeroed = ? WHERE device_id = ?',
    [zeroed ? 1 : 0, deviceId]);
}

/**
 * Remember (or clear, with null) that this board's RawState frame could not be
 * decoded. ⚠️ THIS WAS SWALLOWED. bleTransport.readRawState returned null for
 * a ContractError exactly as for a missing characteristic, so a board running
 * firmware newer than the app looked like one from before 0.9.0 and the sync
 * carried on as if there were nothing to read. The diagnostics screen now
 * tells the two apart from this column.
 */
export async function setLastRawStateError(deviceId: string, message: string | null): Promise<void> {
  await (await db()).runAsync('UPDATE devices SET last_raw_state_error = ? WHERE device_id = ?', [message, deviceId]);
}

export async function setDeviceClock(deviceId: string, epochS: number, uptimeMs: number): Promise<void> {
  await (await db()).runAsync('UPDATE devices SET clock_epoch_s = ?, clock_uptime_ms = ? WHERE device_id = ?', [epochS, uptimeMs, deviceId]);
}

/**
 * What the board reported about itself at this sync.
 *
 * ⚠️ UPTIME GOING BACKWARDS BETWEEN TWO SYNCS IS A REBOOT, and that is the
 * question we have not been able to answer. Free heap falling across a single
 * transfer is the other candidate. Both have always been on the wire; only the
 * diagnostics screen read them, and it stores nothing.
 */
export async function setDeviceHealth(
  deviceId: string, uptimeMs: number, freeHeap: number, lastErrorCode: number,
  ext?: { tempTrimC?: number | null; largestFreeBlock?: number | null; minFreeHeap?: number | null },
): Promise<void> {
  // v25 (firmware 0.47.0 Status bytes 4-15): written as the board said them -
  // a status without the extension stores NULL ("not reported"), so a board
  // flashed back to older firmware does not keep showing a trim it no longer
  // reports. Callers that pass no `ext` leave the three columns alone.
  if (ext) {
    await (await db()).runAsync(
      `UPDATE devices SET clock_epoch_s = ?, clock_uptime_ms = ?, free_heap = ?, last_error_code = ?,
              temp_trim_c = ?, largest_free_block = ?, min_free_heap = ?
        WHERE device_id = ?`,
      [Math.floor(Date.now() / 1000), uptimeMs, freeHeap, lastErrorCode,
       ext.tempTrimC ?? null, ext.largestFreeBlock ?? null, ext.minFreeHeap ?? null, deviceId]);
    return;
  }
  await (await db()).runAsync(
    `UPDATE devices SET clock_epoch_s = ?, clock_uptime_ms = ?, free_heap = ?, last_error_code = ?
      WHERE device_id = ?`,
    [Math.floor(Date.now() / 1000), uptimeMs, freeHeap, lastErrorCode, deviceId]);
}

/** Resolve a device-uptime stamp to wall-clock using the last known pairing. */
export function resolveEpoch(dev: DeviceRow, uptimeMs: number): number | null {
  if (dev.clock_epoch_s == null || dev.clock_uptime_ms == null) return null;
  return Math.round(dev.clock_epoch_s + (uptimeMs - dev.clock_uptime_ms) / 1000);
}

/* ------------------------------- batteries ----------------------------- */

export interface BatteryRow {
  id: Id; vehicle_id: Id; device_id: string | null; chemistry: number;
  rated_cca: number | null; rated_ah: number | null; reserve_capacity_min: number | null;
  group_size: string | null; brand: string | null; part_number: string | null;
  barcode_raw: string | null; date_code: string | null; manufactured_at: number | null;
  installed_at: number | null; removed_at: number | null;
  baseline_resistance: number | null; baseline_source: string | null;
  notes: string | null; created_at: number; updated_at: number;
  /**
   * v22. Where rated_cca came from - 'label' (typed off the label), 'user',
   * 'catalog-midpoint' or 'barcode-title' - and the rating standard. NULL =
   * not recorded (every battery commissioned before v22). Optional so a row
   * literal written before them still type-checks.
   */
  rated_cca_source?: RatedCcaSource | null;
  rating_standard?: RatingStandard | null;
}

export type RatedCcaSource = 'label' | 'user' | 'catalog-midpoint' | 'barcode-title';
export type RatingStandard = 'SAE' | 'EN' | 'DIN' | 'JIS';
export const RATED_CCA_SOURCES: readonly RatedCcaSource[] = ['label', 'user', 'catalog-midpoint', 'barcode-title'];
export const RATING_STANDARDS: readonly RatingStandard[] = ['SAE', 'EN', 'DIN', 'JIS'];

/**
 * The cloud CHECKs these two columns (20261021000000); the local schema cannot
 * (see schema v22), so a value outside the set is refused here, at the one
 * door every write passes, rather than accepted on the phone and refused by
 * every later sync.
 */
function checkBatteryEnums(b: Partial<BatteryRow>): void {
  if (b.rated_cca_source != null && !RATED_CCA_SOURCES.includes(b.rated_cca_source)) {
    throw new Error(`rated_cca_source must be one of ${RATED_CCA_SOURCES.join(', ')}`);
  }
  if (b.rating_standard != null && !RATING_STANDARDS.includes(b.rating_standard)) {
    throw new Error(`rating_standard must be one of ${RATING_STANDARDS.join(', ')}`);
  }
}

export async function currentBattery(vehicleId: Id): Promise<BatteryRow | null> {
  return (await db()).getFirstAsync<BatteryRow>(
    'SELECT * FROM batteries WHERE vehicle_id = ? AND removed_at IS NULL ORDER BY installed_at DESC LIMIT 1',
    [vehicleId]
  );
}

/**
 * Does a battery of THIS vehicle, or one this monitor was on before (a board
 * moved from another vehicle), carry exactly this install date - current or
 * retired? The connect-time write-back asks it about the BOARD's date: one no
 * such battery has is a battery this phone has not seen. Scoped, not global:
 * picked dates are month-granular (the 1st at midday), so another vehicle's
 * battery picked in the same month would otherwise "know" it.
 */
export async function isKnownInstallDate(epochS: number, vehicleId: Id, deviceId: string): Promise<boolean> {
  const row = await (await db()).getFirstAsync<{ n: number }>(
    'SELECT 1 AS n FROM batteries WHERE installed_at = ? AND (vehicle_id = ? OR device_id = ?) LIMIT 1',
    [epochS, vehicleId, deviceId]);
  return row != null;
}

export async function batteryById(id: Id): Promise<BatteryRow | null> {
  return (await db()).getFirstAsync<BatteryRow>('SELECT * FROM batteries WHERE id = ?', [id]);
}

export async function batteryHistory(vehicleId: Id): Promise<BatteryRow[]> {
  return (await db()).getAllAsync<BatteryRow>(
    'SELECT * FROM batteries WHERE vehicle_id = ? ORDER BY installed_at DESC', [vehicleId]
  );
}

/**
 * Give this device's unassigned cranks to a battery.
 *
 * Called when a battery is commissioned, because cranks downloaded before that
 * point carry a NULL battery_id and would otherwise never belong to anything -
 * they would be excluded from the health baseline, which is computed per
 * battery, while still being visible in the list.
 */
/**
 * ⚠️ BOUNDED BY startEpoch WHEN THE BATTERY HAS A PREDECESSOR. This ran on
 * every sync and adopted EVERY unassigned crank, including the old battery's
 * last starts downloaded after the swap, which then fed the new battery's
 * permanent baseline (W1-075). With a boundary - attributionStart(), the
 * moment the previous battery was recorded removed - only cranks timed at or
 * after it are adopted; an untimed one stays NULL, because no time is not
 * evidence of either side. null startEpoch (a vehicle's first battery) keeps
 * the original behaviour: everything unassigned is this battery's.
 */
export async function adoptOrphanCranks(
  deviceId: string, batteryId: Id, startEpoch: number | null = null,
): Promise<number> {
  const res = await (await db()).runAsync(
    `UPDATE crank_events SET battery_id = ?
      WHERE device_id = ? AND battery_id IS NULL AND (? IS NULL OR epoch_s >= ?)`,
    [batteryId, deviceId, startEpoch, startEpoch]);
  return res.changes;
}

/**
 * ⚠️ created_at / updated_at ARE TAKEN FROM THE ROW WHEN IT CARRIES THEM (E45). The cloud pull creates a battery
 * another phone recorded, and this stamped created_at with THIS phone's clock at pull time; the battery push then
 * sent that back (sync.ts sends created_at), so the mirror's created_at became "when a second phone first saw it"
 * (1c8f5733cfae's new battery, 2026-11-16: about five minutes after the swap). learnedReference reads created_at
 * against installed_at to decide whether a battery was recorded when it was fitted, so a restamp is no longer
 * harmless. A locally created battery (no created_at given) is stamped now, as before.
 *
 * ⚠️ AND removed_at. It was written NULL whatever the row said, so a RETIRED battery pulled onto a second phone came
 * back as fitted - and, with created_at/updated_at stamped now, the pull's last-write-wins never corrected it: two
 * "current" batteries, an attribution boundary (attributionStart) of null, and time attribution (E45 (a)) seeing both
 * batteries cover every start since the swap. New batteries pass none and stay NULL.
 */
export async function createBattery(b: Partial<BatteryRow> & { vehicle_id: Id }): Promise<Id> {
  checkBatteryEnums(b);
  const id = b.id ?? newId();
  const t = nowS();
  const createdAt = b.created_at != null && Number.isFinite(b.created_at) ? b.created_at : t;
  const updatedAt = b.updated_at != null && Number.isFinite(b.updated_at) ? b.updated_at : t;
  await (await db()).runAsync(
    `INSERT INTO batteries (id,vehicle_id,device_id,chemistry,rated_cca,rated_ah,reserve_capacity_min,
      group_size,brand,part_number,barcode_raw,date_code,manufactured_at,installed_at,removed_at,
      baseline_resistance,baseline_source,notes,created_at,updated_at,rated_cca_source,rating_standard)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, b.vehicle_id, b.device_id ?? null, b.chemistry ?? Chemistry.Flooded,
     b.rated_cca ?? null, b.rated_ah ?? null, b.reserve_capacity_min ?? null,
     b.group_size ?? null, b.brand ?? null, b.part_number ?? null, b.barcode_raw ?? null,
     b.date_code ?? null, b.manufactured_at ?? null, b.installed_at ?? t, b.removed_at ?? null,
     b.baseline_resistance ?? null, b.baseline_source ?? null, b.notes ?? null, createdAt, updatedAt,
     b.rated_cca_source ?? null, b.rating_standard ?? null]
  );
  return id;
}

/**
 * E46: what this phone takes from the cloud's copy of a battery it already holds, WHATEVER the two updated_at say.
 * Nothing here is an edit, so updated_at is not touched:
 *  - removed_at: a removal the cloud has and this phone does not is adopted. Removal is one-way everywhere - nothing in
 *    the app un-removes a battery (commission.tsx edits only the current one and never names removed_at;
 *    replaceBattery only sets it) - so a NULL here beside a stamp there can only be a stale restore: TestFlight build
 *    11's built-in October bundle (JS 50) wrote removed_at NULL with a newer updated_at for every battery it restored,
 *    and the last-write-wins test below the pull then never let the removal back in. A local removal is never cleared.
 *  - rated_cca_source / rating_standard (v22): filled where this phone holds NULL (an older build's restore did not
 *    know them); a value this phone holds is never overwritten, and a value outside the set is ignored.
 *  - created_at: only ever moves earlier (the earliest stamp is when the battery was recorded; learnedReference reads
 *    it against installed_at).
 * Returns true when a column changed.
 */
export async function adoptBatteryFromCloud(
  id: Id,
  cloud: { removed_at?: number | null; rated_cca_source?: string | null; rating_standard?: string | null; created_at?: number | null },
): Promise<boolean> {
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const removed = num(cloud.removed_at);
  const created = num(cloud.created_at);
  const source = cloud.rated_cca_source != null && RATED_CCA_SOURCES.includes(cloud.rated_cca_source as RatedCcaSource)
    ? cloud.rated_cca_source : null;
  const standard = cloud.rating_standard != null && RATING_STANDARDS.includes(cloud.rating_standard as RatingStandard)
    ? cloud.rating_standard : null;
  const res = await (await db()).runAsync(
    `UPDATE batteries SET
       removed_at       = COALESCE(removed_at, ?),
       rated_cca_source = COALESCE(rated_cca_source, ?),
       rating_standard  = COALESCE(rating_standard, ?),
       created_at       = CASE WHEN ? IS NOT NULL AND ? < created_at THEN ? ELSE created_at END
     WHERE id = ?
       AND ((removed_at IS NULL AND ? IS NOT NULL)
         OR (rated_cca_source IS NULL AND ? IS NOT NULL)
         OR (rating_standard IS NULL AND ? IS NOT NULL)
         OR (? IS NOT NULL AND ? < created_at))`,
    [removed, source, standard, created, created, created, id, removed, source, standard, created, created]);
  return (res.changes ?? 0) > 0;
}

export async function updateBattery(id: Id, patch: Partial<BatteryRow>): Promise<void> {
  checkBatteryEnums(patch);
  const cols = Object.keys(patch).filter((k) => !['id', 'created_at'].includes(k));
  if (!cols.length) return;
  await (await db()).runAsync(
    `UPDATE batteries SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    [...cols.map((c) => (patch as any)[c] ?? null), nowS(), id]
  );
}

/**
 * Retire the current battery and start a fresh health record.
 *
 * ⚠️ THE OLD BATTERY'S UNASSIGNED CRANKS ARE STAMPED FIRST, IN THE SAME
 * TRANSACTION. Every crank on this vehicle's boards that still carries a NULL
 * battery_id at this moment was captured BEFORE the swap was recorded - the
 * common case is a download that ran before the battery was commissioned -
 * so it belongs to the battery being retired. Left NULL, the next sync's
 * adoptOrphanCranks gave them to the NEW battery, and baselineFromCranks
 * then anchored the new battery's lifetime health on the dying one's
 * resistance. Boards are found by vehicle_id so a retired board's cranks are
 * included too; another vehicle's orphans are not touched.
 *
 * removed_at is the attribution boundary for the new battery - see
 * attributionStart - so it is written with the phone clock at this instant,
 * never with a user-picked date.
 */
export async function replaceBattery(vehicleId: Id, next: Partial<BatteryRow>): Promise<Id> {
  const d = await db();
  const cur = await currentBattery(vehicleId);
  let id!: Id;
  await inTransaction(async () => {
    if (cur) {
      const t = nowS();
      await d.runAsync(
        `UPDATE crank_events SET battery_id = ?
          WHERE battery_id IS NULL
            AND device_id IN (SELECT device_id FROM devices WHERE vehicle_id = ?)`,
        [cur.id, vehicleId]);
      await d.runAsync('UPDATE batteries SET removed_at = ?, updated_at = ? WHERE id = ?', [t, t, cur.id]);
      // ⚠️ THE RETIRED BATTERY'S HEALTH ALERTS GO WITH IT (B4.4 review round 1). soh_watch / soh_replace
      // judge the battery they were raised on, and since C2 they clear only on a measured figure of 85 %
      // or more. A new battery that is unrated (D16) or never rests 8 h may never produce one, so the old
      // battery's "replace the battery" stayed open for good. Batch-1 cleared it on the new battery's
      // first result ('unknown' was soh 1), so resolving it here is no quieter than batch-1; the new
      // battery's own cranks raise afresh.
      await d.runAsync(
        `UPDATE alerts SET resolved_at = ? WHERE vehicle_id IS ? AND resolved_at IS NULL AND kind IN ('soh_watch','soh_replace')`,
        [t, vehicleId]);
    }
    id = await createBattery({ ...next, vehicle_id: vehicleId });
  });
  return id;
}

/**
 * The instant from which a crank can belong to this battery: when the
 * vehicle's previous battery was recorded removed. null for a vehicle's first
 * battery, which has no predecessor and therefore no boundary.
 *
 * ⚠️ removed_at, NOT installed_at. installed_at is a user-picked date at day
 * granularity (commission.tsx) and can legitimately sit in the past - "I
 * fitted this on Tuesday". removed_at is the phone's clock at the moment the
 * user recorded the swap, which is the only timestamp here that is both
 * precise and about the handover. The board's own clock is an uncorrected
 * RC oscillator after every reboot, and a battery swap IS a power cycle, so a
 * post-swap crank can be stamped earlier than this boundary; it then stays
 * unattributed, which is the conservative failure.
 */
export async function attributionStart(batteryId: Id, vehicleId: Id): Promise<number | null> {
  const r = await (await db()).getFirstAsync<{ t: number | null }>(
    `SELECT MAX(removed_at) AS t FROM batteries
      WHERE vehicle_id = ? AND id != ? AND removed_at IS NOT NULL`,
    [vehicleId, batteryId]);
  return r?.t ?? null;
}

/**
 * Which battery a crank belongs to, given the current battery and its
 * attribution boundary. Pure, so the rule is testable as a truth table.
 *
 * ⚠️ 0 AND null ARE BOTH "NO TIME". The wire sends 0 when the board had no
 * time sync at capture (CrankEvent.epochS), and 0 is before every boundary,
 * so it falls out as null without a special case - but it is deliberate, not
 * incidental: an untimed crank after a replacement is not evidence of either
 * battery and must not become the new one's baseline.
 */
export function attributeCrank(
  epochS: number | null | undefined, batteryId: Id, startEpoch: number | null,
): Id | null {
  if (startEpoch == null) return batteryId;
  return epochS != null && epochS >= startEpoch ? batteryId : null;
}

/**
 * E45 (a): the battery a crank at `epochS` belongs to BY TIME - the one battery of the vehicle whose
 * [installed_at, removed_at) covers it (removed_at NULL = still fitted) - or null when none or more than one does.
 * Pure.
 *
 * ⚠️ EXACTLY ONE, OR NOTHING. installed_at is a user-picked date that can sit before the moment the previous battery
 * was recorded removed ("fitted on Tuesday", recorded Thursday), so two batteries can cover the same instant; that
 * crank is not evidence of either and is left where it is. An untimed crank (null, 0 - the wire's "no clock") is
 * covered by nothing.
 */
export function coveringBattery(
  epochS: number | null | undefined,
  batteries: readonly Pick<BatteryRow, 'id' | 'installed_at' | 'removed_at'>[],
): Id | null {
  if (epochS == null || !Number.isFinite(epochS) || epochS <= 0) return null;
  const hits = batteries.filter((b) => b.installed_at != null && Number.isFinite(b.installed_at)
    && b.installed_at <= epochS && (b.removed_at == null || epochS < b.removed_at));
  return hits.length === 1 ? hits[0].id : null;
}

/**
 * E45 (a): should a re-key whose battery_id differs from the mirror's be re-sent? Only when this phone's id is the one
 * time attribution gives (coveringBattery: exactly one battery of the vehicle covers the start). Two phones that
 * disagree can then never both push: the one whose id the battery intervals back sends, the other does not (and its
 * own reattributeCranksByTime corrects it); an ambiguous start (no or several covering batteries) is sent by nobody.
 * A NULL local id is never sent over the mirror's. Pure.
 */
export function rekeyBatteryStale(local: string | null, mirror: string | null, covering: string | null): boolean {
  return local != null && local !== mirror && covering === local;
}

/** E45 (a): the batteries of the vehicle this device is on (none when it is on no vehicle), for coveringBattery. */
export async function batteriesOfDevice(deviceId: string): Promise<Pick<BatteryRow, 'id' | 'installed_at' | 'removed_at'>[]> {
  return (await db()).getAllAsync<Pick<BatteryRow, 'id' | 'installed_at' | 'removed_at'>>(
    `SELECT b.id, b.installed_at, b.removed_at FROM batteries b
      JOIN devices d ON d.vehicle_id = b.vehicle_id WHERE d.device_id = ?`, [deviceId]);
}

/**
 * E45 (a): correct a crank whose battery_id CONTRADICTS the time it was taken - re-stamped with coveringBattery
 * when exactly one battery of the same vehicle covers its epoch and that is not the one it carries.
 *
 * ⚠️ WHY A WRITTEN battery_id IS NOT FINAL. Every other write here is NULL-only (adoptOrphanCranks, replaceBattery,
 * insertCranks' attributeCrank), and the pull keeps the mirror's id, so a crank stamped by a phone that did not know
 * of a swap kept the old battery for good: 1c8f5733cfae #36/#37 (2026-11-16 18:56:33Z/18:56:44Z) were made on the new
 * battery (installed 18:55:27Z, the old one removed 18:56:02Z) and carry the old one's id, stored by a pass that
 * did not know of the swap. W1-075 still holds: a start captured before the swap is covered by the OLD battery's
 * interval, whenever it is downloaded, so it stays (or goes back) there.
 *
 * Only within one vehicle: a crank carrying another vehicle's battery (a board moved between cars) is not touched,
 * and a NULL battery_id is adoptOrphanCranks' business. The crank push mark is moved back to the lowest changed
 * seq, as setCaptureRev does, so the normal push re-sends the corrected rows (re-keys: pushRekeyedCranks compares
 * battery_id). Returns the corrected rows.
 */
export async function reattributeCranksByTime(
  vehicleId: Id,
): Promise<Array<{ deviceId: string; seq: number; from: Id; to: Id }>> {
  const d = await db();
  const bats = await d.getAllAsync<Pick<BatteryRow, 'id' | 'installed_at' | 'removed_at'>>(
    'SELECT id, installed_at, removed_at FROM batteries WHERE vehicle_id = ?', [vehicleId]);
  if (bats.length < 2) return [];
  // Candidates: the cranks of this vehicle's batteries that their OWN battery's interval does not cover.
  const rows = await d.getAllAsync<{ device_id: string; seq: number; epoch_s: number; battery_id: Id }>(
    `SELECT c.device_id, c.seq, c.epoch_s, c.battery_id FROM crank_events c JOIN batteries b ON b.id = c.battery_id
      WHERE b.vehicle_id = ? AND c.epoch_s > 0
        AND (b.installed_at IS NULL OR c.epoch_s < b.installed_at OR (b.removed_at IS NOT NULL AND c.epoch_s >= b.removed_at))`,
    [vehicleId]);
  const out: Array<{ deviceId: string; seq: number; from: Id; to: Id }> = [];
  for (const r of rows) {
    const to = coveringBattery(r.epoch_s, bats);
    if (to != null && to !== r.battery_id) out.push({ deviceId: r.device_id, seq: r.seq, from: r.battery_id, to });
  }
  if (!out.length) return out;
  await inTransaction(async () => {
    for (const x of out) {
      await d.runAsync('UPDATE crank_events SET battery_id = ? WHERE device_id = ? AND seq = ? AND battery_id = ?',
        [x.to, x.deviceId, x.seq, x.from]);
    }
    const lowest = new Map<string, number>();
    for (const x of out) if (x.seq >= 0) lowest.set(x.deviceId, Math.min(lowest.get(x.deviceId) ?? Infinity, x.seq));
    for (const [dev, seq] of lowest) {
      await d.runAsync(
        `UPDATE sync_state SET watermark = ?, updated_at = ?
          WHERE scope = 'cranks' AND device_id = ? AND watermark > ?`,
        [Math.max(0, seq - 1), nowS(), dev, Math.max(0, seq - 1)]);
    }
  });
  return out;
}

/* ----------------------------- crank events ---------------------------- */

/**
 * The sync watermark: the highest BOARD seq stored under its own number.
 *
 * ⚠️ RE-KEYED CRANKS (seq < 0, src/domain/crankKey.ts) NEVER RAISE IT. They are
 * starts a renumbered board recorded under a number the phone already held;
 * the board's "newer than N" is about its own numbering, and MAX(seq) cannot
 * see a negative key. The `seq >= 0` says so rather than relying on it.
 */
export async function maxCrankSeq(deviceId: string): Promise<number> {
  const r = await (await db()).getFirstAsync<{ m: number | null }>(
    'SELECT MAX(seq) AS m FROM crank_events WHERE device_id = ? AND seq >= 0', [deviceId]
  );
  return r?.m ?? 0;
}

/** What placeCranks did with one batch. */
export interface CrankPlacementResult {
  /** Stored, with the key each went under (a re-key when its number was taken by a different start). */
  inserted: Array<{ key: number; boardSeq: number; rekeyed: boolean; event: CrankEvent }>;
  /** Already held: the key of the stored crank each record IS. */
  held: Array<{ key: number; boardSeq: number; event: CrankEvent }>;
  /** Held only because the rule could not tell (no time and no uptime on one side) - counted, not silent. */
  unverified: number;
  /** Different starts that could not be given a key (no start time). Reported; never written. */
  unplaceable: Array<{ boardSeq: number; epochS: number | null; reason: string }>;
}

/** Every crank this phone holds under board seq `boardSeq`: its own number, and any re-key of it. */
async function cranksWithBoardSeq(deviceId: string, boardSeq: number): Promise<CrankIdentity[]> {
  const rows = await (await db()).getAllAsync<{ seq: number; epoch_s: number | null; uptime_ms: number | null }>(
    `SELECT seq, epoch_s, uptime_ms FROM crank_events
      WHERE device_id = ? AND (seq = ? OR (seq < 0 AND ((-seq) % ${REKEY_SEQ_SPAN}) = ?))`,
    [deviceId, boardSeq, boardSeq]);
  return rows.map((r) => ({ seq: r.seq, epochS: r.epoch_s, uptimeMs: r.uptime_ms }));
}

/**
 * Store downloaded cranks, each attributed to `battery` only if its time
 * allows - see attributeCrank. The battery may be given as
 * `{ id, startEpoch }` (startEpoch from attributionStart) or, for callers not
 * yet passing a boundary, as a bare id, which is treated as "no boundary" -
 * the pre-fix behaviour, correct for a vehicle's first battery and for the
 * cloud pull, where the row already carries its own battery_id.
 *
 * Returns how many were stored; placeCranks says which, under what key.
 */
export async function insertCranks(
  deviceId: string,
  battery: Id | { id: Id; startEpoch: number | null } | null,
  events: CrankEvent[],
): Promise<number> {
  return (await placeCranks(deviceId, battery, events)).inserted.length;
}

/**
 * ⚠️ A SEQ THE PHONE ALREADY HOLDS IS NOT PROOF IT IS THE SAME CRANK. This was
 * a bare INSERT OR IGNORE keyed (device_id, seq), so every start a renumbered
 * board recorded under a number the phone already held was dropped without a
 * word (1c8f5733cfae, 2026-11-05..07: eleven starts). Each record is now
 * placed by src/domain/crankKey.ts: the same crank (same board seq, start time
 * within SAME_CRANK_TOLERANCE_S or the same capture uptime) is ignored as
 * before; a different start goes to its own number if free, else to its
 * deterministic re-key. Existing rows are never changed or deleted.
 *
 * The same rule applies to the cloud pull (a mirror row may already carry a
 * re-key, and keeps it), so a crank a second phone stored can never arrive
 * twice under two keys.
 */
export async function placeCranks(
  deviceId: string,
  battery: Id | { id: Id; startEpoch: number | null } | null,
  events: CrankEvent[],
): Promise<CrankPlacementResult> {
  const out: CrankPlacementResult = { inserted: [], held: [], unverified: 0, unplaceable: [] };
  if (!events.length) return out;
  const bat = typeof battery === 'string' ? { id: battery, startEpoch: null } : battery;
  const d = await db();
  await inTransaction(async () => {
    for (const e of events) {
      const boardSeq = boardSeqOf(e.seq);
      const where = placeCrank(e, await cranksWithBoardSeq(deviceId, boardSeq));
      if (where.action === 'held') {
        out.held.push({ key: where.key, boardSeq, event: e });
        if (where.unverified) out.unverified++;
        continue;
      }
      if (where.action === 'unplaceable') {
        out.unplaceable.push({ boardSeq, epochS: e.epochS ?? null, reason: where.reason });
        continue;
      }
      const batteryId = bat ? attributeCrank(e.epochS, bat.id, bat.startEpoch) : null;
      // OR IGNORE stays as the last guard: placement already established the key is free.
      const res = await d.runAsync(
        `INSERT OR IGNORE INTO crank_events
         (device_id,seq,battery_id,epoch_s,uptime_ms,v_rest,v_min,i_peak,duration_ms,r_int,cca_est,temp_c,sample_count,flags,bucket_ms,pre_points,v_max,i_max,i_at_vmin,t_vmin_ms,t_ipeak_ms,t_recover_ms,t_catch_ms)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [deviceId, where.key, batteryId, e.epochS ?? null, e.uptimeMs, e.vRest, e.vMin, e.iPeak,
         e.durationMs, e.rInt, e.ccaEst, e.tempC ?? null, e.sampleCount, e.flags,
         e.bucketMs ?? null, e.prePoints ?? 0,
         e.vMax ?? null, e.iMax ?? null, e.iAtVmin ?? null,
         e.tVminMs ?? null, e.tIpeakMs ?? null, e.tRecoverMs ?? null, e.tCatchMs ?? null]
      );
      if (res.changes > 0) out.inserted.push({ key: where.key, boardSeq, rekeyed: where.rekeyed, event: e });
    }
  });
  if (out.unplaceable.length) {
    console.warn(`[cranks] ${deviceId}: ${out.unplaceable.length} start(s) not stored - ${out.unplaceable[0].reason}`);
  }
  return out;
}

/**
 * The key of the stored crank a board record IS (crankKey.ts sameCrank), or
 * null when the phone does not hold it - including when it holds a DIFFERENT
 * start under the same number, which is how a renumbered board is recognised.
 */
export async function heldCrankKey(deviceId: string, e: CrankIdentity): Promise<number | null> {
  const where = placeCrank(e, await cranksWithBoardSeq(deviceId, boardSeqOf(e.seq)));
  return where.action === 'held' ? where.key : null;
}

/**
 * The seq to ask the BOARD for when fetching this crank's trace, or null when
 * the board no longer means this crank by that number (a later start, after a
 * renumbering, now holds it): the waveform transfer carries no identity, so
 * asking would return the other start's trace. See waveformCandidates.
 */
export async function traceBoardSeq(deviceId: string, key: number): Promise<number | null> {
  const bs = boardSeqOf(key);
  const current = currentKeyByBoardSeq(await cranksWithBoardSeq(deviceId, bs)).get(bs);
  return current === key ? bs : null;
}

export interface CrankRow {
  device_id: string; seq: number; battery_id: Id | null; epoch_s: number | null;
  uptime_ms: number; v_rest: number; v_min: number; i_peak: number;
  duration_ms: number; r_int: number | null; cca_est: number | null;
  temp_c: number | null; sample_count: number; flags: number;
  bucket_ms: number | null; pre_points: number | null;
  v_max: number | null; i_max: number | null; i_at_vmin: number | null;
  t_vmin_ms: number | null; t_ipeak_ms: number | null;
  t_recover_ms: number | null; t_catch_ms: number | null;
  /** v22: the capture revision (plan 4.3) and where it came from; NULL = not known. */
  capture_rev?: number | null; capture_rev_source?: CaptureRevSource | null;
}

/** 'record': the crank's own flags carried CAPTURE_REV. 'timeline': inferred from the firmware history (B3.3). */
export type CaptureRevSource = 'record' | 'timeline';

export function rowToCrank(r: CrankRow): CrankEvent {
  return {
    // ⚠️ r_int: NULL OR 0 IS "NOT MEASURED", NEVER A READING. This was
    // `?? 0`, which turned a NULL into a 0-ohm crank; and rows decoded before
    // R_INT_NOT_MEASURED hold the 0 the firmware sent for its NaN, and a phone
    // on an older JS build stores the sentinel itself as 4294.97 (measuredRInt).
    seq: r.seq, uptimeMs: r.uptime_ms, epochS: r.epoch_s, vRest: r.v_rest, vMin: r.v_min,
    iPeak: r.i_peak, durationMs: r.duration_ms, rInt: measuredRInt(r.r_int), ccaEst: r.cca_est ?? 0,
    tempC: r.temp_c, sampleCount: r.sample_count, flags: r.flags,
    // ?? null, never ?? 0 — see the v2 migration. 0 is the wire's "this device
    // does not report an axis", and decodeWaveform keys on it.
    bucketMs: r.bucket_ms ?? null, prePoints: r.pre_points ?? 0,
    // ?? null throughout: 0 A and 0 ms are real readings, so a missing column
    // must not become one. See the v3 migration.
    vMax: r.v_max ?? null, iMax: r.i_max ?? null, iAtVmin: r.i_at_vmin ?? null,
    tVminMs: r.t_vmin_ms ?? null, tIpeakMs: r.t_ipeak_ms ?? null,
    tRecoverMs: r.t_recover_ms ?? null, tCatchMs: r.t_catch_ms ?? null,
  };
}

export async function listCranks(deviceId: string, limit = 100, batteryId?: Id | null): Promise<CrankEvent[]> {
  const d = await db();
  // ⚠️ `battery_id IS NULL` HAS TO BE INCLUDED OR THE FIRST CRANK VANISHES.
  // insertCranks stamps whatever battery existed at DOWNLOAD time, and the
  // common order is: pair the monitor, crank the engine, sync, and only then
  // commission the battery. Those rows carry NULL, so a strict `= ?` hid them
  // the moment a battery was created - the vehicle screen said "No crank events
  // recorded yet" while the device reported one stored, which is exactly what
  // Chris saw. A crank on this device with no battery assigned is still this
  // device's crank; commissionBattery() adopts them, and this covers the gap
  // for anything already on the phone.
  const rows = batteryId
    ? await d.getAllAsync<CrankRow>(
        'SELECT * FROM crank_events WHERE device_id = ? AND (battery_id = ? OR battery_id IS NULL) ORDER BY epoch_s DESC, seq DESC LIMIT ?',
        [deviceId, batteryId, limit])
    : await d.getAllAsync<CrankRow>(
        'SELECT * FROM crank_events WHERE device_id = ? ORDER BY epoch_s DESC, seq DESC LIMIT ?',
        [deviceId, limit]);
  return rows.map(rowToCrank);
}

/**
 * STRICTLY this battery's cranks - `battery_id = ?` and nothing else.
 *
 * ⚠️ FOR THE BASELINE, NOT FOR SCREENS. listCranks() deliberately includes
 * `battery_id IS NULL` rows so a crank is never hidden from the user; that
 * leniency is exactly what let the previous battery's unattributed starts
 * become the new battery's "when new" resistance. The health anchor must be
 * computed only from cranks positively attributed to the battery it anchors.
 */
export async function listCranksForBattery(deviceId: string, batteryId: Id, limit = 200): Promise<CrankEvent[]> {
  const rows = await (await db()).getAllAsync<CrankRow>(
    'SELECT * FROM crank_events WHERE device_id = ? AND battery_id = ? ORDER BY epoch_s DESC, seq DESC LIMIT ?',
    [deviceId, batteryId, limit]);
  return rows.map(rowToCrank);
}

export async function listCranksForBatteries(deviceId: string, batteryIds: readonly Id[], limit = 200): Promise<CrankEvent[]> {
  if (!batteryIds.length) return [];
  const rows = await (await db()).getAllAsync<CrankRow>(
    `SELECT * FROM crank_events WHERE device_id = ? AND battery_id IN (${batteryIds.map(() => '?').join(',')})
      ORDER BY epoch_s DESC, seq DESC LIMIT ?`,
    [deviceId, ...batteryIds, limit]);
  return rows.map(rowToCrank);
}

/**
 * The newest n sequence numbers this device has on the phone, highest first.
 * The board's flash ring keeps twelve waveforms (kMaxCranksOnDisk, firmware
 * Store.h), so `recentCrankSeqs(id, 12)` is "every trace still fetchable" -
 * what the sync compares against the traces it already holds, so a download
 * that failed once is asked for again while the board still has it.
 */
export async function recentCrankSeqs(deviceId: string, n: number): Promise<number[]> {
  const rows = await (await db()).getAllAsync<{ seq: number }>(
    'SELECT seq FROM crank_events WHERE device_id = ? AND seq >= 0 ORDER BY seq DESC LIMIT ?', [deviceId, n]);
  return rows.map((r) => r.seq);
}

/**
 * The cranks whose trace the board may still hold, as (key, board seq) pairs.
 *
 * ⚠️ A WAVEFORM REQUEST NAMES A BOARD seq, AND THE BOARD ANSWERS WITH WHATEVER
 * IT NOW HOLDS UNDER THAT NUMBER. The trace blob carries no identity, so after
 * a renumbering "seq 11" is the new #11, and saving it under the old #11's key
 * would put one start's trace under another's summary. So a key is a candidate
 * only while it is the crank its board seq CURRENTLY means (crankKey.ts
 * currentKeyByBoardSeq: the newest start sharing that number).
 *
 * The candidates are the newest `n` plain keys by seq (what recentCrankSeqs
 * gave before) and the newest `n` current re-keys by time - a board that
 * restarted below the phone's highest number keeps its newest twelve traces
 * under LOW numbers, which a seq order alone would never reach. Asking for one
 * the board has rotated out costs one refusal, remembered for the session.
 */
export async function waveformCandidates(
  deviceId: string, n: number,
): Promise<Array<{ key: number; boardSeq: number; epochS: number | null }>> {
  const rows = await (await db()).getAllAsync<{ seq: number; epoch_s: number | null; uptime_ms: number | null }>(
    'SELECT seq, epoch_s, uptime_ms FROM crank_events WHERE device_id = ?', [deviceId]);
  const current = new Set(currentKeyByBoardSeq(rows.map((r) => ({ seq: r.seq, epochS: r.epoch_s, uptimeMs: r.uptime_ms }))).values());
  const live = rows.filter((r) => current.has(r.seq));
  const plain = live.filter((r) => !isRekeyed(r.seq)).sort((a, b) => b.seq - a.seq).slice(0, n);
  const rekeyed = live.filter((r) => isRekeyed(r.seq)).sort((a, b) => a.seq - b.seq).slice(0, n);
  return [...plain, ...rekeyed].map((r) => ({ key: r.seq, boardSeq: boardSeqOf(r.seq), epochS: r.epoch_s }));
}

export async function getCrank(deviceId: string, seq: number): Promise<CrankEvent | null> {
  const r = await (await db()).getFirstAsync<CrankRow>(
    'SELECT * FROM crank_events WHERE device_id = ? AND seq = ?', [deviceId, seq]);
  return r ? rowToCrank(r) : null;
}

/* ------------------------------- waveforms ----------------------------- */

/**
 * ⚠️ THREE DECIMALS ON tMs, NOT A WHOLE MILLISECOND. The board stores one
 * point per 256 us conversion, so `Math.round(p.tMs)` put four consecutive
 * points on one millisecond and the inrush edge - about twenty samples wide
 * at full rate - resolved to five steps, in the local trace and, through the
 * sync forwarder, in the cloud. The firmware was blamed for it; the rounding
 * was here. The microsecond grid is exactly what bucket_us was introduced to
 * guarantee, and the packer is the one place that was discarding it.
 */
export async function saveWaveform(deviceId: string, seq: number, points: WaveformPoint[]): Promise<void> {
  const packed = JSON.stringify(points.map((p) =>
    [Math.round(p.tMs * 1000) / 1000, +p.volts.toFixed(3), +p.amps.toFixed(1)]));
  await (await db()).runAsync(
    'INSERT OR REPLACE INTO waveforms (device_id,seq,points) VALUES (?,?,?)', [deviceId, seq, packed]);
}

/**
 * A stored trace, with its time axis REBUILT from the crank record.
 *
 * ⚠️ WHEN THE CRANK HAS A BUCKET, THE STORED tMs IS NOT CONSULTED. The axis
 * is (i - pre_points) * bucket_ms, the same arithmetic decodeWaveform uses on
 * the wire, from the two values the crank_events row already carries. That
 * repairs, on THIS phone, every trace the old packer rounded onto whole
 * milliseconds without a migration. Only a crank with no bucket - firmware
 * before the field, or the wire's 0 for "not reported" - falls back to what
 * was stored, which decodeWaveform keys on the same way.
 *
 * ⚠️ IT DOES NOT REPAIR THE MIRROR. pushWaveforms sends only seqs the mirror
 * LACKS, so a trace already up there with an integer axis is never re-sent
 * and stays wrong (W1-057). Repairing those rows is a live write against
 * crank_events.bucket_ms/pre_points - OPEN_WORK "Cloud waveforms".
 *
 * ⚠️ ROUNDED TO 3 DECIMALS, as saveWaveform and waveformRow do. 0.256 is not
 * exact in binary, so the raw product came back as -79.61600000000001 and
 * reached the export verbatim; the microsecond grid is all bucket_us means.
 */
export async function getWaveform(deviceId: string, seq: number): Promise<WaveformPoint[] | null> {
  const r = await (await db()).getFirstAsync<{ points: string; bucket_ms: number | null; pre_points: number | null }>(
    `SELECT w.points, c.bucket_ms, c.pre_points
       FROM waveforms w
       LEFT JOIN crank_events c ON c.device_id = w.device_id AND c.seq = w.seq
      WHERE w.device_id = ? AND w.seq = ?`, [deviceId, seq]);
  if (!r) return null;
  const bucket = r.bucket_ms;
  const pre = r.pre_points ?? 0;
  return (JSON.parse(r.points) as [number, number, number][]).map(([tMs, volts, amps], i) => ({
    tMs: bucket ? Math.round((i - pre) * bucket * 1000) / 1000 : tMs, volts, amps,
  }));
}

/* ------------------------------ link events ---------------------------- */

export type LinkEvent = 'down' | 'up';
/**
 * B4.6: the phone set the board's clock (store.ts, right after a successful
 * SetTime; epoch_s = the phone time sent). Stored in link_events but NOT a
 * link event: listLinkEvents, listAllLinkEvents and the cloud push
 * (linkEventsForSync - the mirror's CHECK allows only 'up'/'down') leave it
 * out, so the trip gaps, the Problems timeline and the push read exactly what
 * they read before. listSetTimes is the one reader (lib/dq detectClock).
 */
export type SetTimeEvent = 'settime';
/** The rows every link-event reader sees: never 'settime'. */
const LINK_ONLY = "event IN ('up','down')";
export interface LinkEventRow {
  epoch_s: number; event: LinkEvent; reason: string | null;
  /**
   * On an 'up': esp_reset_reason() as the board reported it at reconnect
   * (STATUS byte 28, firmware >= 0.26; see src/domain/resetReason.ts for the
   * names) and its millis(). null = not reported, never 0. An uptime under two
   * minutes IS a boot, and the reason says what kind - the evidence that tells
   * "it keeps disconnecting" from "it keeps rebooting".
   */
  reset_reason: number | null;
  uptime_ms: number | null;
  /**
   * On an 'up' from firmware 0.29+: the crash report read from DeviceInfo on
   * that connect (bytes 16-29; names in src/domain/crashReport.ts). All NULL
   * from older firmware; the phase and bulk columns also NULL when the
   * report's CRUMBS_VALID bit is clear. ds_* are deciseconds, as on the wire.
   * Every SELECT here returns them; optional only so a row built by hand (a
   * test, a caller predating v18) still type-checks, and absent reads as null.
   */
  crash_flags?: number | null;
  loop_phase?: number | null;
  ble_phase?: number | null;
  sampler_phase?: number | null;
  bulk_op?: number | null;
  exc_pc?: number | null;
  ds_since_connect?: number | null;
  ds_since_bulk?: number | null;
}

/** The link_events columns a crash report fills, as one list for every SELECT. */
const LINK_COLS = 'epoch_s,event,reason,reset_reason,uptime_ms,crash_flags,loop_phase,ble_phase,'
  + 'sampler_phase,bulk_op,exc_pc,ds_since_connect,ds_since_bulk';

/**
 * A LastReset as the eight link_events columns. Exported for the tests.
 *
 * ⚠️ THE PHASES ARE NULL UNLESS CRUMBS_VALID. After a power-on or a reboot
 * command the firmware sends them as zeros, and 0 is a real value of every
 * phase enum ("Idle", "None", "Top") - storing it would put a stuck-in-Idle
 * diagnosis on a reset that was never a crash.
 */
export function crashColumns(r: LastReset | null | undefined): Record<
  'crash_flags' | 'loop_phase' | 'ble_phase' | 'sampler_phase' | 'bulk_op' | 'exc_pc'
  | 'ds_since_connect' | 'ds_since_bulk', number | null> {
  const ds = (sec: number | null) => (sec == null ? null : Math.round(sec * 10));
  const v = !!r?.crumbsValid;
  return {
    crash_flags: r ? r.flags : null,
    loop_phase: r && v ? r.loopPhase : null,
    ble_phase: r && v ? r.blePhase : null,
    sampler_phase: r && v ? r.samplerPhase : null,
    bulk_op: r && v ? r.bulkOp : null,
    exc_pc: r?.excPc ?? null,
    ds_since_connect: r ? ds(r.sinceConnectS) : null,
    ds_since_bulk: r ? ds(r.sinceBulkS) : null,
  };
}

/**
 * Record that the phone lost or regained the monitor.
 *
 * ⚠️ INSERT OR IGNORE, AND THE EVENT IS PART OF THE KEY. A reconnect storm can
 * fire several callbacks inside the same second; without the primary key
 * swallowing those, one drop writes a handful of identical rows and the trip
 * page reports four disconnections that were one.
 *
 * `reason` is free text for humans reading a trip; nothing branches on it.
 * `extra` is the structured part: the reset reason and uptime read from
 * STATUS on an 'up', which the alerts pass counts (countRecentBoots).
 */
export async function recordLinkEvent(
  deviceId: string, event: LinkEvent | SetTimeEvent, reason: string | null = null, epochS = nowS(),
  extra?: { resetReason?: number | null; uptimeMs?: number | null; lastReset?: LastReset | null },
): Promise<void> {
  const c = crashColumns(extra?.lastReset);
  await (await db()).runAsync(
    `INSERT OR IGNORE INTO link_events
       (device_id,epoch_s,event,reason,reset_reason,uptime_ms,crash_flags,loop_phase,ble_phase,
        sampler_phase,bulk_op,exc_pc,ds_since_connect,ds_since_bulk)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [deviceId, epochS, event, reason, extra?.resetReason ?? null, extra?.uptimeMs ?? null,
     c.crash_flags, c.loop_phase, c.ble_phase, c.sampler_phase, c.bulk_op, c.exc_pc,
     c.ds_since_connect, c.ds_since_bulk]
  );
}

/**
 * How often the board has (re)booted recently, from the 'up' rows whose
 * uptime says it had only just started, and the reset cause of the newest.
 *
 * ⚠️ A BOOT IS AN UPTIME UNDER TWO MINUTES ON RECONNECT, not any reconnect:
 * a link that drops and comes back to a board that has been up for an hour is
 * a radio problem, not a restart, and must not feed the "keeps restarting"
 * alert. An 'up' with no uptime recorded - firmware before STATUS carried
 * it, or a readStatus that failed - is not evidence of either. lastResetReason
 * is that of the newest recent BOOT, which on a 0.25.0 board is null: "last
 * cause unknown" is the honest answer, not the most recent row that happened
 * to carry one. 120 000 ms is src/domain/resetReason.ts's isRecentBoot bound.
 *
 * ⚠️ AND IT COUNTS DISTINCT BOOTS, NOT 'up' ROWS. One boot followed by three
 * quick reconnects inside its first two minutes is four rows with a small
 * uptime, and was counted as four restarts - "restarted 4 times" about a
 * board that restarted once and a radio that dropped thrice. Each row
 * implies its boot INSTANT, epoch_s - uptime_ms/1000; rows whose instants
 * lie within BOOT_SAME_S of a boot's first are that boot. 10 s covers the
 * phone clock's whole seconds and the read latency; real boots closer than
 * that cannot each complete a connect, so they are not split falsely.
 */
const BOOT_SAME_S = 10;

export async function countRecentBoots(
  deviceId: string, sinceEpoch: number,
): Promise<{ n: number; lastResetReason: number | null }> {
  const rows = await (await db()).getAllAsync<{ epoch_s: number; uptime_ms: number; reset_reason: number | null }>(
    `SELECT epoch_s, uptime_ms, reset_reason FROM link_events
      WHERE device_id = ? AND event = 'up' AND epoch_s >= ?
        AND uptime_ms IS NOT NULL AND uptime_ms < 120000
      ORDER BY epoch_s ASC`, [deviceId, sinceEpoch]);
  const instants = rows.map((r) => r.epoch_s - r.uptime_ms / 1000).sort((a, b) => a - b);
  let n = 0;
  let anchor = -Infinity;
  for (const t of instants) {
    if (t - anchor > BOOT_SAME_S) { n++; anchor = t; }
  }
  return { n, lastResetReason: rows.length ? rows[rows.length - 1].reset_reason ?? null : null };
}

export async function listLinkEvents(
  deviceId: string, sinceEpoch: number, untilEpoch = nowS(),
): Promise<LinkEventRow[]> {
  return (await db()).getAllAsync<LinkEventRow>(
    `SELECT ${LINK_COLS} FROM link_events
      WHERE device_id = ? AND epoch_s BETWEEN ? AND ? AND ${LINK_ONLY} ORDER BY epoch_s ASC`,
    [deviceId, sinceEpoch, untilEpoch]
  );
}

/**
 * The phone's recorded time syncs ('settime' rows, B4.6) since `sinceEpoch`
 * (phone clock), oldest first, shaped as lib/dq link events.
 */
export async function listSetTimes(deviceId: string, sinceEpoch: number):
    Promise<{ epoch_s: number; event: SetTimeEvent; reset_reason: null; uptime_ms: null }[]> {
  const rows = await (await db()).getAllAsync<{ epoch_s: number }>(
    `SELECT epoch_s FROM link_events
      WHERE device_id = ? AND event = 'settime' AND epoch_s >= ? ORDER BY epoch_s ASC`,
    [deviceId, sinceEpoch]);
  return rows.map((r) => ({ epoch_s: r.epoch_s, event: 'settime', reset_reason: null, uptime_ms: null }));
}

/* -------------------------------- samples ------------------------------ */

/**
 * The log, as the board sent it. No plausibility gate here: a 0.000 V frame is
 * stored, mirrored and exported as the board logged it, and excluded from the
 * AGGREGATE by rollupAndPrune. Rewriting or dropping it at the door would make
 * the fault invisible, which is the one thing this table must never do.
 *
 * tempC is `number | null` because INT16_MIN on the wire is "no sensor"
 * (decodeLogSamples maps it; 0.22-0.27 boards write 0, indistinguishable from
 * 0.00 C). The column has always been nullable.
 */
export async function insertSamples(
  deviceId: string, samples: Array<Omit<LogSample, 'tempC'> & { tempC: number | null }>,
): Promise<number> {
  if (!samples.length) return 0;
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    let lowestNew = Infinity;
    for (const s of samples) {
      const res = await d.runAsync(
        'INSERT OR IGNORE INTO samples (device_id,epoch_s,volts,amps,temp_c,soc) VALUES (?,?,?,?,?,?)',
        [deviceId, s.epochS, s.volts, s.amps, s.tempC, s.soc]
      );
      n += res.changes;
      if (res.changes > 0 && s.epochS < lowestNew) lowestNew = s.epochS;
    }
    // ⚠️ E46: A NEW ROW BELOW WHAT THE NEXT PUSH WILL SEND LOWERS THE PUSH MARK TO IT. The push sends from the mark
    // less SAMPLE_PUSH_OVERLAP_S, and the prune keeps nothing below the mark, so a row inserted further down would be
    // neither sent nor kept. A board fetch never reaches that far (sampleFetchSince starts at the newest stored row,
    // less the reboot lookback) - except when it began before a cloud pull set the mark on an empty board
    // (insertPulledSamples) and landed after it. Lowering only ever sends or keeps more.
    if (Number.isFinite(lowestNew)) {
      await d.runAsync(
        `UPDATE sync_state SET watermark = ?, updated_at = ?
          WHERE scope = 'samples' AND device_id = ? AND watermark > 0 AND ? < watermark - ?`,
        [lowestNew, nowS(), deviceId, lowestNew, SAMPLE_PUSH_OVERLAP_S]);
    }
  });
  return n;
}

/**
 * ⚠️ E46: ROWS PULLED FROM THE MIRROR, AND WHEN THIS DEVICE HELD NONE OF ITS OWN FOR THE BOARD, THE PUSH MARK MOVES PAST
 * THEM. pushSamples sends everything past its mark, and a fresh install's mark is 0, so its second sync uploaded every
 * row the restore had just downloaded (181,917 sample rows on 2026-12-02's account, about 39 MB, waking every other
 * phone over realtime). Rows that came from the mirror and are the only rows held for the board are all in the mirror,
 * so nothing below the newest of them is unsent; the mark says so, and the prune guard stays truthful. Only rows at or
 * before `nowS` count (a future-stamped row must not become the mark, as for latestSample). One transaction, so a
 * board download (insertSamples) cannot land between the count and the mark; one that began before and lands after
 * lowers the mark again (insertSamples). A device that already held rows for the board - its own, or an earlier pull's
 * - is left exactly as before: the overlap re-sends the last SAMPLE_PUSH_OVERLAP_S, as for any push.
 */
export async function insertPulledSamples(
  deviceId: string, samples: Array<Omit<LogSample, 'tempC'> & { tempC: number | null }>, nowSec: number,
): Promise<number> {
  if (!samples.length) return 0;
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    const held = (await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM samples WHERE device_id = ?', [deviceId]))?.n ?? 0;
    const mark = (await d.getFirstAsync<{ watermark: number }>(
      "SELECT watermark FROM sync_state WHERE scope = 'samples' AND device_id = ?", [deviceId]))?.watermark ?? 0;
    let newest = 0;
    for (const s of samples) {
      const res = await d.runAsync(
        'INSERT OR IGNORE INTO samples (device_id,epoch_s,volts,amps,temp_c,soc) VALUES (?,?,?,?,?,?)',
        [deviceId, s.epochS, s.volts, s.amps, s.tempC, s.soc]
      );
      n += res.changes;
      if (s.epochS <= nowSec && s.epochS > newest) newest = s.epochS;
    }
    if (held === 0 && mark === 0 && newest > 0) {
      await d.runAsync(
        `INSERT INTO sync_state (scope,device_id,watermark,updated_at) VALUES ('samples',?,?,?)
         ON CONFLICT(scope,device_id) DO UPDATE SET watermark = excluded.watermark, updated_at = excluded.updated_at`,
        [deviceId, newest, nowS()]);
    }
  });
  return n;
}

export interface SampleRow { epoch_s: number; volts: number; amps: number; temp_c: number | null; soc: number | null }

export async function listSamples(deviceId: string, sinceEpoch: number, untilEpoch = nowS()): Promise<SampleRow[]> {
  return (await db()).getAllAsync<SampleRow>(
    'SELECT epoch_s,volts,amps,temp_c,soc FROM samples WHERE device_id = ? AND epoch_s BETWEEN ? AND ? ORDER BY epoch_s ASC',
    [deviceId, sinceEpoch, untilEpoch]
  );
}

/**
 * A fingerprint of the samples in [sinceEpoch, untilEpoch], both inclusive, computed in SQLite with no rows
 * materialised: count, sum, min and max of epoch_s. Samples are INSERT OR IGNORE on (device_id, epoch_s), so
 * a stored row never changes; any insert or prune inside the span changes the count or the sum. The marking
 * passes (lib/tempHealth.ts) use it to reuse their last result instead of re-reading tens of thousands of
 * rows on every refresh (Chris, 2026-10-22).
 */
export async function sampleSpanFingerprint(deviceId: string, sinceEpoch: number, untilEpoch: number): Promise<string> {
  const r = await (await db()).getFirstAsync<{ n: number; s: number | null; a: number | null; b: number | null }>(
    'SELECT COUNT(*) n, SUM(epoch_s) s, MIN(epoch_s) a, MAX(epoch_s) b FROM samples WHERE device_id = ? AND epoch_s BETWEEN ? AND ?',
    [deviceId, sinceEpoch, untilEpoch]);
  return `${r?.n ?? 0}:${r?.s ?? 0}:${r?.a ?? ''}:${r?.b ?? ''}`;
}

/**
 * sampleSpanFingerprint and the rows' values: also the totals of volts, amps and temp_c and the count of
 * temperatures, computed in SQLite with no rows materialised. A screen that keeps a result computed from the
 * whole log (lib/tripsData.ts) reuses it only while this is unchanged, so even a row deleted and written back
 * with other values is a new log.
 */
export async function sampleContentStamp(deviceId: string, sinceEpoch: number, untilEpoch: number): Promise<string> {
  const r = await (await db()).getFirstAsync<Record<string, number | null>>(
    `SELECT COUNT(*) n, SUM(epoch_s) s, MIN(epoch_s) a, MAX(epoch_s) b, TOTAL(volts) v, TOTAL(amps) i,
            TOTAL(temp_c) t, COUNT(temp_c) tn, TOTAL(soc) c
       FROM samples WHERE device_id = ? AND epoch_s BETWEEN ? AND ?`,
    [deviceId, sinceEpoch, untilEpoch]);
  return ['n', 's', 'a', 'b', 'v', 'i', 't', 'tn', 'c'].map((k) => r?.[k] ?? '').join(':');
}

/*
 * Stamps of the other tables the drive screen reads (lib/boardInputs.ts driveInputsKey), made like
 * sampleContentStamp: one aggregate row each, no rows materialised. estimator_state and location_points are
 * INSERT OR REPLACE on their key, so a row rewritten in place under the same key changes the stamp through
 * the totals of the columns the screen reads, not only through the count.
 */

/** The board's estimator reads: count, sum and max of read_at, and the totals of the park accumulator's columns. */
export async function estimatorStateStamp(deviceId: string): Promise<string> {
  const r = await (await db()).getFirstAsync<Record<string, number | null>>(
    `SELECT COUNT(*) n, SUM(read_at) s, MAX(read_at) b, TOTAL(park_as) pa, TOTAL(park_seconds) ps,
            TOTAL(park_rest_as) ra, TOTAL(park_rest_seconds) rs, TOTAL(park_open) po, TOTAL(park_rest_net) rn
       FROM estimator_state WHERE device_id = ?`, [deviceId]);
  return ['n', 's', 'b', 'pa', 'ps', 'ra', 'rs', 'po', 'rn'].map((k) => r?.[k] ?? '').join(':');
}

/** The board's hourly rollups: count, sum and max of hour_s, and the totals of what the temperature judge reads. */
export async function rollupStamp(deviceId: string): Promise<string> {
  const r = await (await db()).getFirstAsync<Record<string, number | null>>(
    `SELECT COUNT(*) k, SUM(hour_s) s, MAX(hour_s) b, TOTAL(temp_avg) t, TOTAL(v_max) v, TOTAL(n) rn
       FROM sample_rollups WHERE device_id = ?`, [deviceId]);
  return ['k', 's', 'b', 't', 'v', 'rn'].map((k) => r?.[k] ?? '').join(':');
}

/** The fixes listLocations returns for [fromEpoch, toEpoch]: count, sum of epoch_s and the totals of every value. */
export async function locationStamp(deviceId: string, fromEpoch: number, toEpoch: number): Promise<string> {
  const r = await (await db()).getFirstAsync<Record<string, number | null>>(
    `SELECT COUNT(*) n, SUM(epoch_s) s, TOTAL(lat) la, TOTAL(lng) lo, TOTAL(accuracy_m) ac, TOTAL(speed_mps) sp,
            TOTAL(altitude_m) al
       FROM location_points WHERE device_id = ? AND epoch_s BETWEEN ? AND ?`, [deviceId, fromEpoch, toEpoch]);
  return ['n', 's', 'la', 'lo', 'ac', 'sp', 'al'].map((k) => r?.[k] ?? '').join(':');
}

/** The link events listLinkEvents returns for [sinceEpoch, untilEpoch] (INSERT OR IGNORE, never edited). */
export async function linkEventStamp(deviceId: string, sinceEpoch: number, untilEpoch: number): Promise<string> {
  const r = await (await db()).getFirstAsync<Record<string, number | null>>(
    `SELECT COUNT(*) n, SUM(epoch_s) s, TOTAL(event = 'up') u
       FROM link_events WHERE device_id = ? AND epoch_s BETWEEN ? AND ? AND ${LINK_ONLY}`,
    [deviceId, sinceEpoch, untilEpoch]);
  return ['n', 's', 'u'].map((k) => r?.[k] ?? '').join(':');
}

/**
 * How many samples lie in [sinceEpoch, untilEpoch], both inclusive: a primary-key range count, no rows
 * materialised. The alert pass's park-row cache (alertInputs.parkRowsIncremental) uses it to notice a
 * backfilled row before reusing what it already read.
 */
export async function countSamples(deviceId: string, sinceEpoch: number, untilEpoch: number): Promise<number> {
  const r = await (await db()).getFirstAsync<{ n: number }>(
    'SELECT COUNT(*) n FROM samples WHERE device_id = ? AND epoch_s BETWEEN ? AND ?', [deviceId, sinceEpoch, untilEpoch]);
  return r?.n ?? 0;
}

/**
 * The newest sample in a window, as one row.
 *
 * ⚠️ BOTH BOUNDS, AND until DEFAULTS TO NOW. The store read a 30-day window
 * (90 in sync) through listSamples and took the last element - thousands of
 * rows to find one. The one-row query with only a lower bound has a trap: a
 * row the board stamped in the FUTURE after a clock jump would be "the latest",
 * and in sync() the watermark the next device fetch starts from, so everything
 * logged between now and the bogus stamp would never be fetched. Keeping the
 * upper bound listSamples already applied means the two reads agree.
 */
export async function latestSample(deviceId: string, sinceEpoch: number, untilEpoch = nowS()): Promise<SampleRow | null> {
  return (await db()).getFirstAsync<SampleRow>(
    'SELECT epoch_s,volts,amps,temp_c,soc FROM samples WHERE device_id = ? AND epoch_s BETWEEN ? AND ? ORDER BY epoch_s DESC LIMIT 1',
    [deviceId, sinceEpoch, untilEpoch]
  );
}

/**
 * The newest sample in [sinceEpoch, untilEpoch] at or above `volts` (a drive: CHARGING_VOLTS), or null. One row,
 * found in SQLite, so the rest log (state/restInputs.ts) can reach back to the drive before a long rest without
 * reading the 14 days in between into JS on every fleet refresh (E35). NULL volts never match, as a non-finite
 * volts never counts as a drive in rowsBackToLastDrive.
 */
export async function latestSampleAtOrAbove(deviceId: string, volts: number, sinceEpoch: number, untilEpoch: number): Promise<SampleRow | null> {
  return (await db()).getFirstAsync<SampleRow>(
    'SELECT epoch_s,volts,amps,temp_c,soc FROM samples WHERE device_id = ? AND epoch_s BETWEEN ? AND ? AND volts >= ? ORDER BY epoch_s DESC LIMIT 1',
    [deviceId, sinceEpoch, untilEpoch, volts]
  );
}

/**
 * Fold raw samples into hourly buckets and drop raw rows older than the
 * retention window. Without this a device logging every minute accumulates half
 * a million rows a year and the history charts get slower every week.
 *
 * ⚠️ E46: THE WINDOW IS SAMPLE_RETENTION_S (30 days, the cloud's) AND IT RUNS FOR EVERY BOARD AFTER EVERY PULL
 * (sync.ts), not only for the board this phone syncs over BLE - so every device holds the same raw log.
 *
 * ⚠️ WHOLE HOURS ONLY, AND THE LARGER AGGREGATE WINS. This runs on every sync,
 * so the retention cutoff walks through each hour minute by minute. It used to
 * aggregate the slice of the hour below the cutoff, prune it, and on conflict
 * REPLACE n, the averages and the current envelope with that slice's - so the
 * last few minutes of every hour in history won, and the rollups the long-range
 * charts read (and the mirror receives) were essentially all wrong once pruning
 * began. Now the aggregate covers hours that are COMPLETELY behind the cutoff,
 * raw rows are deleted only in whole hours, and a re-roll of an hour that still
 * has raw rows therefore sees all of them. On conflict: envelope = widest of
 * both; averages and n = whichever side summarises MORE samples. A late partial
 * insert can never shrink n or overwrite an average; a fuller re-roll always
 * can. There is deliberately no additive merge (n + excluded.n), because a
 * re-roll of rows already counted would double them.
 *
 * ⚠️ IMPLAUSIBLE ROWS ARE EXCLUDED FROM THE AGGREGATE, NOT FROM THE TABLE.
 * epoch_s below PLAUSIBLE_EPOCH_FLOOR is a pre-time-sync stamp (the 1970
 * rollups in the mirror came from one); volts below MIN_PLAUSIBLE_VOLTS is a
 * dead converter (the 98 zero-volt frames of 2026-09-25). Neither is a
 * measurement of the battery, so neither may set an hour's v_min - but both
 * are still pruned with their hour, still pushed, and still exported as logged.
 *
 * ⚠️ SO ARE INTERLEAVED ROWS (plan B4.6). A row under a live INTERLEAVED
 * annotation may belong to a second log stream written with another clock
 * (lib/dq detectInterleave); averaged into an hour it blends two moments'
 * voltage, current and temperature. It is left out of the aggregate and kept
 * in the table, pruned with its hour like any other. An annotation that
 * arrives after its hour was rolled up does not rewrite that rollup: the
 * larger aggregate wins on conflict, and nothing here shrinks a stored n.
 */
export async function rollupAndPrune(deviceId: string, retainDays = SAMPLE_RETENTION_S / 86400): Promise<void> {
  const d = await db();
  const hourCut = hourFloor(nowS() - retainDays * 86400);
  await d.runAsync(
    `INSERT INTO sample_rollups (device_id,hour_s,v_min,v_max,v_avg,a_min,a_max,a_avg,temp_avg,soc_avg,n)
     SELECT device_id, (epoch_s/3600)*3600, MIN(volts), MAX(volts), AVG(volts),
            MIN(amps), MAX(amps), AVG(amps), AVG(temp_c), AVG(soc), COUNT(*)
     FROM samples WHERE device_id = ? AND epoch_s < ? AND epoch_s >= ? AND volts >= ?
       AND NOT EXISTS (SELECT 1 FROM data_annotations a
                        WHERE a.device_id = samples.device_id AND a.kind = 'INTERLEAVED'
                          AND a.retracted_at IS NULL AND a.from_s <= samples.epoch_s
                          AND (a.to_s IS NULL OR a.to_s >= samples.epoch_s))
     GROUP BY device_id, (epoch_s/3600)
     ON CONFLICT(device_id,hour_s) DO UPDATE SET
       v_min = MIN(COALESCE(sample_rollups.v_min, excluded.v_min), COALESCE(excluded.v_min, sample_rollups.v_min)),
       v_max = MAX(COALESCE(sample_rollups.v_max, excluded.v_max), COALESCE(excluded.v_max, sample_rollups.v_max)),
       a_min = MIN(COALESCE(sample_rollups.a_min, excluded.a_min), COALESCE(excluded.a_min, sample_rollups.a_min)),
       a_max = MAX(COALESCE(sample_rollups.a_max, excluded.a_max), COALESCE(excluded.a_max, sample_rollups.a_max)),
       v_avg    = CASE WHEN excluded.n >= sample_rollups.n THEN excluded.v_avg    ELSE sample_rollups.v_avg    END,
       a_avg    = CASE WHEN excluded.n >= sample_rollups.n THEN excluded.a_avg    ELSE sample_rollups.a_avg    END,
       temp_avg = CASE WHEN excluded.n >= sample_rollups.n THEN excluded.temp_avg ELSE sample_rollups.temp_avg END,
       soc_avg  = CASE WHEN excluded.n >= sample_rollups.n THEN excluded.soc_avg  ELSE sample_rollups.soc_avg  END,
       n        = CASE WHEN excluded.n >= sample_rollups.n THEN excluded.n        ELSE sample_rollups.n        END`,
    [deviceId, hourCut, PLAUSIBLE_EPOCH_FLOOR, MIN_PLAUSIBLE_VOLTS]
  );
  // ⚠️ NEVER PRUNE A SAMPLE THE MIRROR HAS NOT SEEN. The time cutoff alone
  // deleted raw samples after `retainDays` regardless of whether they had ever
  // been uploaded, so a phone offline for a fortnight lost full-resolution data
  // from BOTH copies at once - the cloud never received it and the phone threw
  // it away. Only the hourly rollup survived, and an hourly average cannot be
  // used to re-derive a coulomb count or re-run an algorithm offline, which is
  // the entire reason this data is kept.
  //
  // A zero watermark means nothing has ever been pushed - either the user is
  // not signed in, or the first sync has not happened. Pruning by time alone
  // there is deliberate: an offline-only phone would otherwise grow without
  // bound, and there is no mirror whose contents we would be protecting.
  //
  // ⚠️ FLOORED TO THE HOUR, SO THE CUTOFF IS ONLY EVER LOWERED, NEVER RAISED.
  // Deleting part of an hour is what made the next re-roll undercount it.
  const pushed = await syncWatermark('samples', deviceId);
  const safeCutoff = hourFloor(pushed > 0 ? Math.min(hourCut, pushed) : hourCut);
  await d.runAsync('DELETE FROM samples WHERE device_id = ? AND epoch_s < ?', [deviceId, safeCutoff]);
}

export interface RollupRow {
  hour_s: number; v_min: number; v_max: number; v_avg: number;
  a_min: number | null; a_max: number | null; a_avg: number;
  temp_avg: number | null; soc_avg: number | null;
  /** How many raw samples this hour summarises. NOT NULL in both databases. */
  n: number;
}

/**
 * ⚠️ SELECT n, a_min AND a_max, OR THE MIRROR REJECTS THE WHOLE PUSH. This
 * listed seven columns and omitted those three. `n` is `not null` in the cloud
 * table, so `(r as any).n` came out undefined, the push sent null, and Postgres
 * refused every rollup with `null value in column "n" ... violates not-null
 * constraint`. The sync surfaced it as "2 item(s) did not sync" and the
 * long-range chart simply had no cloud copy.
 *
 * a_min/a_max were a quieter version of the same thing: the columns exist and
 * hold real data, the push hardcoded null, so the current envelope was dropped
 * on the way to the mirror and could never be recovered from it.
 */
/**
 * The board's logged state of charge, averaged per hour, over the raw samples
 * still on the phone (rollupAndPrune keeps SAMPLE_RETENTION_S, 30 days; older hours are in the
 * rollups' soc_avg). For the vehicle screen's state-of-charge history.
 */
export async function listHourlySoc(deviceId: string, sinceEpoch: number): Promise<{ hour_s: number; soc: number }[]> {
  return (await db()).getAllAsync<{ hour_s: number; soc: number }>(
    `SELECT (epoch_s / 3600) * 3600 AS hour_s, AVG(soc) AS soc FROM samples
      WHERE device_id = ? AND epoch_s >= ? AND soc IS NOT NULL
      GROUP BY hour_s ORDER BY hour_s ASC`,
    // The floor as well as the caller's bound: pre-time-sync rows sit at epoch ~0.
    [deviceId, Math.max(sinceEpoch, PLAUSIBLE_EPOCH_FLOOR)],
  );
}

/**
 * E45 (the AGM charging advisory, alertInputs.agmChargingEvidence): the highest logged voltage of each hour in
 * [fromS, toS], from the RAW samples. sample_rollups only holds hours older than rollupAndPrune's retention (SAMPLE_RETENTION_S, 30 days),
 * so recent drives exist only here. The same plausibility floor as the rollup (MIN_PLAUSIBLE_VOLTS).
 */
export async function hourlyVoltMax(deviceId: string, fromS: number, toS: number): Promise<{ hour_s: number; v_max: number; temp_c: number | null }[]> {
  // temp_c: the board's mean temperature over the hour's CHARGING rows (13.2 V or more), the temperature the
  // regulator was compensating for (review S2b); null when none of them carried one.
  return (await db()).getAllAsync<{ hour_s: number; v_max: number; temp_c: number | null }>(
    `SELECT (epoch_s/3600)*3600 AS hour_s, MAX(volts) AS v_max,
            AVG(CASE WHEN volts >= 13.2 THEN temp_c END) AS temp_c FROM samples
      WHERE device_id = ? AND epoch_s >= ? AND epoch_s <= ? AND volts >= ?
      GROUP BY (epoch_s/3600) ORDER BY hour_s`,
    [deviceId, fromS, toS, MIN_PLAUSIBLE_VOLTS]);
}

export async function listRollups(deviceId: string, sinceEpoch: number): Promise<RollupRow[]> {
  // ⚠️ hour_s >= PLAUSIBLE_EPOCH_FLOOR AS WELL AS THE CALLER'S BOUND. A
  // pre-time-sync sample became a rollup at hour_s = 0, and because the
  // rollups watermark starts at 0 it was re-pushed to the mirror on every
  // sync and appeared in every export and every restore. The junk rows are
  // left in place locally - they are evidence - and simply never listed; the
  // two in the cloud are Chris's call.
  return (await db()).getAllAsync<RollupRow>(
    `SELECT hour_s,v_min,v_max,v_avg,a_min,a_max,a_avg,temp_avg,soc_avg,n
       FROM sample_rollups WHERE device_id = ? AND hour_s >= ? AND hour_s >= ? ORDER BY hour_s ASC`,
    [deviceId, sinceEpoch, PLAUSIBLE_EPOCH_FLOOR]
  );
}

/* ------------------------------ SoC state ------------------------------ */

export async function loadSocState(deviceId: string): Promise<SocState | null> {
  const r = await (await db()).getFirstAsync<any>('SELECT * FROM soc_state WHERE device_id = ?', [deviceId]);
  if (!r) return null;
  return {
    soc: r.soc, confidence: r.confidence, restedSeconds: r.rested_seconds,
    // ⚠️ seconds_since_anchor IS A RUNTIME COUNTER, NOT A WALL-CLOCK ONE. It
    // only advances inside stepSoc, which only runs on live BLE telemetry
    // (store.ts's connectInner), so it freezes the instant the phone
    // disconnects and simply resumes from that frozen value on reconnect -
    // the gap spent disconnected is never counted. chargeFigure's cross-phone
    // age comparison (2026-10-07) assumes this number IS the wall-clock age
    // of the local anchor; without this, a phone that has been gone for days
    // still reports an anchor only as old as its last CONNECTED session,
    // which is exactly the case that comparison exists to catch. updated_at
    // is the wall-clock instant this row was last written (saveSocState,
    // below), so the gap since then is real elapsed time the counter missed.
    secondsSinceAnchor: r.seconds_since_anchor + Math.max(0, nowS() - r.updated_at),
    driftAh: r.drift_ah,
    // ⚠️ THE COLUMN DOES NOT EXIST YET, SO INFER IT RATHER THAN DEFAULT IT
    // true. A row persisted before this change could be the old hardcoded
    // 0.5/0.2 seed, and treating that as anchored would restore exactly the
    // fabricated 50 % this change removes. Confidence above the seed's 0.2 can
    // only have come from a real OCV pull, so it is the honest discriminator.
    anchored: (r.anchored != null) ? !!r.anchored : (r.confidence > 0.25),
  };
}

export async function saveSocState(deviceId: string, s: SocState): Promise<void> {
  await (await db()).runAsync(
    `INSERT INTO soc_state (device_id,soc,confidence,rested_seconds,seconds_since_anchor,drift_ah,anchored,updated_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(device_id) DO UPDATE SET soc=excluded.soc, confidence=excluded.confidence,
       rested_seconds=excluded.rested_seconds, seconds_since_anchor=excluded.seconds_since_anchor,
       drift_ah=excluded.drift_ah, anchored=excluded.anchored, updated_at=excluded.updated_at`,
    [deviceId, s.soc, s.confidence, s.restedSeconds, s.secondsSinceAnchor, s.driftAh,
     s.anchored ? 1 : 0, nowS()]
  );
}

/**
 * v22: the rested anchor the phone's own counter was seeded from (B3.2 fills
 * it). Kept beside the SocState row and written by its own function, so
 * saveSocState - which names its columns - never erases it. LOCAL ONLY, like
 * soc_state. Every field null = "no anchor recorded", never 0 or false.
 */
export interface SocAnchor {
  /** 'rested12h' (a 12-hour truth), 'seed12h' (seeded from one), or another B3.2 kind. */
  kind: string | null;
  epochS: number | null;
  /** Seconds parked when the anchor was taken. */
  parkedS: number | null;
  tempC: number | null;
  tempValid: boolean | null;
  voltsCalibrated: boolean | null;
}

export async function loadSocAnchor(deviceId: string): Promise<SocAnchor | null> {
  const r = await (await db()).getFirstAsync<{
    anchor_kind: string | null; anchor_epoch_s: number | null; anchor_parked_s: number | null;
    anchor_temp_c: number | null; anchor_temp_valid: number | null; anchor_volts_cal: number | null;
  }>(`SELECT anchor_kind, anchor_epoch_s, anchor_parked_s, anchor_temp_c, anchor_temp_valid, anchor_volts_cal
        FROM soc_state WHERE device_id = ?`, [deviceId]);
  if (!r) return null;
  return {
    kind: r.anchor_kind ?? null, epochS: r.anchor_epoch_s ?? null, parkedS: r.anchor_parked_s ?? null,
    tempC: r.anchor_temp_c ?? null,
    tempValid: r.anchor_temp_valid == null ? null : r.anchor_temp_valid !== 0,
    voltsCalibrated: r.anchor_volts_cal == null ? null : r.anchor_volts_cal !== 0,
  };
}

/**
 * Write the anchor columns of an EXISTING soc_state row. Returns false when
 * there is no row: an anchor without the state it seeded would read back as a
 * state nobody saved, so the caller saves the SocState first.
 */
export async function saveSocAnchor(deviceId: string, a: SocAnchor): Promise<boolean> {
  const bool = (v: boolean | null) => (v == null ? null : (v ? 1 : 0));
  const res = await (await db()).runAsync(
    `UPDATE soc_state SET anchor_kind = ?, anchor_epoch_s = ?, anchor_parked_s = ?,
            anchor_temp_c = ?, anchor_temp_valid = ?, anchor_volts_cal = ?
      WHERE device_id = ?`,
    [a.kind, a.epochS, a.parkedS, a.tempC, bool(a.tempValid), bool(a.voltsCalibrated), deviceId]);
  return res.changes > 0;
}

/* -------------------------------- alerts ------------------------------- */

export interface AlertRow {
  id: Id; vehicle_id: Id | null; device_id: string | null; kind: string;
  severity: 'info' | 'warn' | 'critical'; title: string; body: string | null;
  created_at: number; acknowledged_at: number | null; snoozed_until: number | null; notified_at: number | null;
  /**
   * When the CONDITION stopped being true, not when the user dismissed it.
   *
   * Those are different events and conflating them is what produced 49
   * identical alerts: acknowledged_at is "I have seen this", resolved_at is
   * "this is no longer happening". Only the second one may re-arm the alert.
   */
  resolved_at: number | null;
}

/**
 * Raise an alert for a condition that is currently true.
 *
 * ⚠️ DEDUPES ON (vehicle, kind) WHILE THE ALERT IS UNRESOLVED - ACKNOWLEDGED
 * OR NOT. The old predicate required `acknowledged_at IS NULL`, which meant
 * dismissing a condition that was still true re-armed it: "Got it", then the
 * same alert again two minutes later, for ever. An acknowledgement has to
 * survive the condition persisting, or it does not mean anything.
 *
 * Re-arming happens when the condition CLEARS, not on a timer - see
 * resolveMissingAlerts. A recurrence after that is genuinely new and deserves
 * to be told.
 */
export async function raiseAlert(a: Omit<AlertRow, 'id' | 'created_at' | 'acknowledged_at' | 'snoozed_until' | 'notified_at' | 'resolved_at'>): Promise<Id | null> {
  const d = await db();
  const live = await d.getFirstAsync<AlertRow>(SQL_FIND_LIVE, [a.vehicle_id, a.kind]);
  if (live) return null;
  const id = newId();
  await d.runAsync(
    'INSERT INTO alerts (id,vehicle_id,device_id,kind,severity,title,body,created_at) VALUES (?,?,?,?,?,?,?,?)',
    [id, a.vehicle_id, a.device_id, a.kind, a.severity, a.title, a.body, nowS()]
  );
  return id;
}

/**
 * Close every unresolved alert for this vehicle whose condition no longer
 * fires. This is what lets an acknowledgement be permanent AND lets a genuine
 * recurrence be reported.
 *
 * ⚠️ IT ALSO MAKES A FIXED PROBLEM DISAPPEAR BY ITSELF, which is the half
 * nobody asks for and everybody expects: charge the battery and the low-charge
 * alert clears on the next pass rather than sitting in the inbox waiting to be
 * dismissed by hand.
 *
 * ⚠️ E46: AND ONLY KINDS THIS BUILD EVALUATES (`evaluated`, by default every kind domain/alerts knows). A kind
 * added by a newer build is that build's to close: a JS 80 phone closed JS 81's agm_undercharge on every pass.
 * E52: the default also closes the kinds this build RETIRED (domain/alertKinds.ts RETIRED_ALERT_KINDS): it knows
 * them and knows they never fire, so an open one is resolved rather than left open for good.
 *
 * ⚠️ SCOPED TO ONE VEHICLE AND CALLED ONLY WITH THE KINDS THAT WERE ACTUALLY
 * EVALUATED. Passing an empty list for a vehicle whose device is absent would
 * resolve everything about it - a monitor out of range would silently clear
 * every warning it had raised.
 */
export async function resolveMissingAlerts(
  vehicleId: Id, stillFiring: string[], evaluated: readonly string[] = [...EVALUATED_ALERT_KINDS, ...RETIRED_ALERT_KINDS],
): Promise<number> {
  // E46: never a kind this build does not evaluate (domain/alertKinds.ts). An empty `evaluated` closes nothing.
  if (!evaluated.length) return 0;
  const d = await db();
  const r = await d.runAsync(sqlResolveMissing(stillFiring.length, evaluated.length),
    [nowS(), vehicleId, ...stillFiring, ...evaluated]);
  return r.changes ?? 0;
}

/**
 * Adopt an alert from the mirror, keeping its id.
 *
 * ⚠️ NOT raiseAlert. That one mints a new id and refuses a duplicate of any
 * OPEN alert of the same kind — correct for something the app just detected,
 * and wrong for one that already exists under an id the mirror knows, which it
 * would either skip or clone under a second id that can never be reconciled.
 *
 * ⚠️ ACKNOWLEDGEMENT IS MERGED MONOTONICALLY, NOT LAST-WRITE-WINS. Dismissing
 * an alert is a one-way act, so taking the earliest non-null stamp from either
 * side needs no clock comparison and cannot resurrect something already
 * dismissed on the other phone — which is the failure people actually notice,
 * because it looks like the dismissal did not work.
 */
export async function upsertCloudAlert(a: AlertRow): Promise<void> {
  await (await db()).runAsync(SQL_UPSERT_CLOUD,
    [a.id, a.vehicle_id, a.device_id, a.kind, a.severity, a.title, a.body,
     a.created_at, a.acknowledged_at, a.snoozed_until ?? null, a.notified_at,
     a.resolved_at ?? null]);
}

export async function listAlerts(includeAcknowledged = false): Promise<AlertRow[]> {
  const d = await db();
  // ⚠️ snoozed_until HAS TO BE IN THE PREDICATE OR SNOOZE DOES NOTHING.
  // snoozeAlert writes the column and this only ever filtered on
  // acknowledged_at, so the alert stayed exactly where it was - the user taps
  // "3 days", the row does not move, and the only reasonable conclusion is that
  // the button is broken. Acknowledge and snooze are different intents:
  // acknowledge means "I have dealt with this", snooze means "not now", and
  // hiding it until the date is the whole of what snooze promises.
  return includeAcknowledged
    ? d.getAllAsync<AlertRow>('SELECT * FROM alerts ORDER BY created_at DESC LIMIT 200')
    : d.getAllAsync<AlertRow>(
        SQL_LIST_OPEN, [nowS()]);
}

/**
 * The kinds currently on the books for a vehicle - unresolved, whether or
 * not acknowledged - so the alerts pass can decide what to keep open.
 *
 * Same predicate as SQL_FIND_LIVE (alertSql.ts), applied to the whole
 * vehicle: `resolved_at IS NULL` and nothing about acknowledgement or snooze,
 * because the question is which CONDITIONS are recorded, not which the user
 * is being shown. `vehicle_id IS ?` so a null vehicle matches null, as there.
 */
export async function listOpenAlertKinds(vehicleId: Id | null): Promise<string[]> {
  const rows = await (await db()).getAllAsync<{ kind: string }>(
    'SELECT DISTINCT kind FROM alerts WHERE vehicle_id IS ? AND resolved_at IS NULL', [vehicleId]);
  return rows.map((r) => r.kind);
}

export async function acknowledgeAlert(id: Id): Promise<void> {
  await (await db()).runAsync('UPDATE alerts SET acknowledged_at = ? WHERE id = ?', [nowS(), id]);
}

export async function snoozeAlert(id: Id, days: number): Promise<void> {
  await (await db()).runAsync('UPDATE alerts SET snoozed_until = ? WHERE id = ?', [nowS() + days * 86400, id]);
}

/**
 * ⚠️ UNUSED UNTIL NOTIFICATIONS EXIST. Nothing calls this and alerts.notified_at
 * is NULL on every live alert: expo-notifications is installed and imported by
 * nothing, push_tokens is empty, and runAlertPass only runs inside a BLE sync,
 * so an absent owner is never alerted even with this wired. Kept because it is
 * the one write that feature needs and the column already exists on both
 * sides; see OPEN_WORK "Push / local notifications are NOT implemented".
 */
export async function markAlertNotified(id: Id): Promise<void> {
  await (await db()).runAsync('UPDATE alerts SET notified_at = ? WHERE id = ?', [nowS(), id]);
}

/**
 * Delete the seeded demo fleet and everything hanging off it, leaving real
 * measurements alone.
 *
 * ⚠️ THE ONLY OTHER WAY OUT WAS resetAll(), WHICH TAKES THE REAL DATA TOO.
 * seedDemoFleet() runs whenever the app opens on an empty database, so a user
 * who paired a board after first launch has three fake vehicles sitting beside
 * their real one for ever — in the fleet list, in the CSV export, and in any
 * screen that counts vehicles — and the only button offered was "Delete all
 * local data". Simulated rows are exactly the ones whose device carries
 * transport = 'sim'; nothing real is ever written with it.
 */
export async function removeDemoData(): Promise<number> {
  const d = await db();
  const sims = await d.getAllAsync<{ device_id: string; vehicle_id: string | null }>(
    "SELECT device_id, vehicle_id FROM devices WHERE transport = 'sim'");
  if (!sims.length) return 0;
  for (const s of sims) {
    // ⚠️ EVERY DEVICE-KEYED TABLE, AND __tests__/resetAll.test.ts DERIVES THE
    // LIST FROM THE SCHEMA SO THE NEXT ONE CANNOT BE MISSED. This list stopped
    // at soc_state while ocv_readings, estimator_state, location_points,
    // link_events and sync_state were added around it, so the demo fleet's
    // "measurements" outlived the demo fleet. Keyed strictly to the sim's
    // device_id: this runs on every launch beside real data.
    for (const t of ['waveforms', 'crank_events', 'samples', 'sample_rollups', 'soc_state',
                     'ocv_readings', 'estimator_state', 'location_points', 'link_events',
                     'sync_state', 'device_calibration', 'app_events',
                     // v22. The simulator's own rows only (keyed to its device_id
                     // above): a demo board's annotations describe no measurement.
                     // Real annotations are retracted, never deleted.
                     'data_annotations', 'temp_references',
                     // v26 (E45): a demo board's held routes.
                     'route_holds', 'route_held_fixes']) {
      await d.runAsync(`DELETE FROM ${t} WHERE device_id = ?`, [s.device_id]);
    }
    await d.runAsync('DELETE FROM devices WHERE device_id = ?', [s.device_id]);
    if (s.vehicle_id) {
      await d.runAsync('DELETE FROM alerts WHERE vehicle_id = ?', [s.vehicle_id]);
      await d.runAsync('DELETE FROM batteries WHERE vehicle_id = ?', [s.vehicle_id]);
      await d.runAsync('DELETE FROM vehicles WHERE id = ?', [s.vehicle_id]);
    }
  }
  return sims.length;
}

/** Wipe everything — used by the demo reset and by "start over" in settings. */
/**
 * ⚠️ NO LONGER REACHABLE FROM THE UI, AND IT MUST STAY THAT WAY. This drops
 * every local table. The account is the system of record and the phone is a
 * cache of it, so the best case is "everything downloads again" and the worst
 * case is a crank waveform that had not synced yet - which the monitor's
 * twelve-deep ring has since overwritten, so it exists nowhere else. That is
 * pure downside and the button is gone. Kept only for tests and recovery
 * tooling.
 */
export async function resetAll(): Promise<void> {
  const d = await db();
  // ⚠️ EVERY TABLE, AND THE TEST DERIVES "EVERY" FROM THE SCHEMA. This list
  // was written by hand and estimator_state, location_points and link_events
  // were added after it; location_points - where the car has been - survived
  // "delete all local data". __tests__/resetAll.test.ts seeds one row into each
  // CREATE TABLE in MIGRATIONS and requires all of them empty afterwards.
  await d.execAsync(`DELETE FROM alerts; DELETE FROM soc_state; DELETE FROM sample_rollups;
    DELETE FROM samples; DELETE FROM waveforms; DELETE FROM crank_events;
    DELETE FROM ocv_readings; DELETE FROM sync_state;
    DELETE FROM estimator_state; DELETE FROM location_points; DELETE FROM link_events;
    DELETE FROM device_calibration; DELETE FROM app_events;
    DELETE FROM data_annotations; DELETE FROM temp_references; DELETE FROM fleet_cache;
    DELETE FROM route_holds; DELETE FROM route_held_fixes;
    DELETE FROM batteries; DELETE FROM devices; DELETE FROM vehicles;`);
}

/* ------------------------------ fleet cache ----------------------------- */

/** The one fleet_cache row (v23): the last computed fleet, encoded by src/state/fleetCache.ts. */
export interface FleetCacheRow { format: number; js_build: number; computed_at_ms: number; body: string }

/** Replace the cached fleet. Derived and local only: never synced. */
export async function saveFleetCache(r: FleetCacheRow): Promise<void> {
  await (await db()).runAsync(
    'INSERT OR REPLACE INTO fleet_cache (id,format,js_build,computed_at_ms,body) VALUES (1,?,?,?,?)',
    [r.format, r.js_build, r.computed_at_ms, r.body]);
}

/** The cached fleet row, or null when there is none. */
export async function loadFleetCache(): Promise<FleetCacheRow | null> {
  return (await db()).getFirstAsync<FleetCacheRow>(
    'SELECT format, js_build, computed_at_ms, body FROM fleet_cache WHERE id = 1');
}

/* ----------------------------- OCV readings ----------------------------- */

export interface OcvRow {
  device_id: string;
  epoch_s: number;
  volts: number;
  temp_c: number | null;
  soc: number | null;
  rested_s: number;
  /**
   * Which OCV -> SoC curve produced `soc` ('bci-v1' = flooded from 2026-10-01; 'agm-v1' etc. per chemistry from E45). A stored
   * soc is what the app told the user at the time and is never recomputed, so
   * without this every row written before the curve changed is ambiguous.
   * NULL = written before the column existed, i.e. the superseded line. LOCAL
   * ONLY until 20261021000000: from then it is pushed and pulled with the row.
   */
  soc_method: string | null;
  /**
   * v22: the firmware the phone had recorded for the board when the row was
   * written (devices.firmware). NULL = written before v22, or not known.
   */
  firmware?: string | null;
}

/**
 * Record a rested open-circuit voltage.
 *
 * ⚠️ RATE-LIMITED AGAINST THE LAST STORED ROW, NOT AGAINST A TIMER IN MEMORY.
 * A parked car rests for days and telemetry arrives twice a second, so without
 * a bound this would write 170,000 near-identical rows a day. The app restarts,
 * reconnects and re-subscribes constantly, so an in-memory cooldown would reset
 * every time and is not a bound at all.
 *
 * Returns true when a row was actually written.
 */
export async function recordOcv(
  deviceId: string,
  r: { epochS: number; volts: number; tempC: number | null; soc: number | null; restedS: number;
       /** See OcvRow.soc_method. Optional so the cloud pull, which has no method, can omit it. */
       socMethod?: string | null;
       /**
        * See OcvRow.firmware. undefined = stamp the board's current firmware
        * from the devices row (a reading taken now); null = not known (a row
        * restored from the mirror without one - today's firmware would be a
        * guess about a past reading).
        */
       firmware?: string | null },
  minGapSeconds = 3600,
): Promise<boolean> {
  const d = await db();
  const last = await d.getFirstAsync<{ epoch_s: number; rested_s: number }>(
    'SELECT epoch_s, rested_s FROM ocv_readings WHERE device_id = ? ORDER BY epoch_s DESC LIMIT 1',
    [deviceId]);
  // The decision is in the domain layer and unit-tested; this only applies it.
  if (!shouldRecordOcv(
        last ? { epochS: last.epoch_s, restedS: last.rested_s } : null,
        { epochS: r.epochS, restedS: r.restedS },
        minGapSeconds)) return false;
  const firmware = r.firmware !== undefined ? r.firmware : await currentFirmware(deviceId);
  await d.runAsync(
    `INSERT OR REPLACE INTO ocv_readings (device_id,epoch_s,volts,temp_c,soc,rested_s,soc_method,firmware)
     VALUES (?,?,?,?,?,?,?,?)`,
    [deviceId, r.epochS, r.volts, r.tempC, r.soc, r.restedS, r.socMethod ?? null, firmware ?? null]);
  return true;
}

export async function listOcv(deviceId: string, sinceEpoch = 0, limit = 500): Promise<OcvRow[]> {
  return (await db()).getAllAsync<OcvRow>(
    'SELECT * FROM ocv_readings WHERE device_id = ? AND epoch_s >= ? ORDER BY epoch_s DESC LIMIT ?',
    [deviceId, sinceEpoch, limit]);
}

/* ------------------------------ sync state ------------------------------ */

/**
 * How far a given table has been mirrored for a device.
 *
 * ⚠️ WRITTEN ONLY AFTER THE PUSH IS ACCEPTED. If the upload fails halfway the
 * watermark stays where it was and the next run re-sends — which is safe
 * because every cloud write is an upsert on a natural key and cannot
 * double-count. Advancing it optimistically would silently skip whatever was
 * in flight when the connection dropped, and nothing would ever notice.
 */
export async function syncWatermark(scope: string, deviceId = ''): Promise<number> {
  if (scope === '__owner__' || scope === '__deleted__')
    throw new Error(`${scope} is not a data scope`);
  const r = await (await db()).getFirstAsync<{ watermark: number }>(
    'SELECT watermark FROM sync_state WHERE scope = ? AND device_id = ?', [scope, deviceId]);
  return r?.watermark ?? 0;
}

/**
 * Forget every watermark, so the next push re-uploads everything.
 *
 * ⚠️ CALLED WHEN THE OWNER CHANGES, AND WITHOUT IT SIGNING INTO A DIFFERENT
 * ACCOUNT SILENTLY LOSES DATA. The watermarks record what the CLOUD has, but
 * they are keyed only by (scope, device) - not by who owns it. Sign out and
 * into another account and every mark is still high, so the push skips
 * everything that was already mirrored for the previous owner: the new account
 * receives only rows recorded from that moment on, and the phone reports a
 * successful sync the whole time. Resetting costs one full re-upload, which an
 * upsert makes harmless.
 *
 * ⚠️ EXCEPT THE CRANK-LIST MARK (C1 review round 3, note; state/crankListMark.ts). Those two scopes are not
 * about the cloud: they say whether THIS phone's crank table is known to be missing cranks the board holds.
 * Deleted here, the fleet path judged a quiet log against an incomplete crank table until the next failed
 * pass set the mark again. Kept, an owner change cannot clear it; a pass whose list lands still does.
 */
export const LOCAL_SYNC_STATE_SCOPES = ['device:crank_list_incomplete', 'device:cranks_listed_at'] as const;
export async function resetSyncWatermarks(): Promise<void> {
  await (await db()).runAsync(
    `DELETE FROM sync_state WHERE scope NOT IN (${LOCAL_SYNC_STATE_SCOPES.map(() => '?').join(',')})`,
    [...LOCAL_SYNC_STATE_SCOPES]);
}

/** The owner id the watermarks belong to, or null if never recorded. */
export async function syncOwner(): Promise<string | null> {
  const r = await (await db()).getFirstAsync<{ device_id: string }>(
    "SELECT device_id FROM sync_state WHERE scope = '__owner__'");
  return r?.device_id ?? null;
}

export async function setSyncOwner(ownerId: string): Promise<void> {
  await (await db()).runAsync(
    `INSERT INTO sync_state (scope,device_id,watermark,updated_at) VALUES ('__owner__',?,0,?)
     ON CONFLICT(scope,device_id) DO UPDATE SET updated_at = excluded.updated_at`,
    [ownerId, Math.floor(Date.now() / 1000)]);
}

export async function setSyncWatermark(scope: string, deviceId: string, watermark: number): Promise<void> {
  await (await db()).runAsync(
    `INSERT INTO sync_state (scope,device_id,watermark,updated_at) VALUES (?,?,?,?)
     ON CONFLICT(scope,device_id) DO UPDATE SET watermark = excluded.watermark, updated_at = excluded.updated_at`,
    [scope, deviceId, watermark, Math.floor(Date.now() / 1000)]);
}

/** Cranks past a sequence watermark, oldest first so a partial push still advances. */
export async function listCranksForSyncSince(
  deviceId: string, sinceSeq: number, limit = 500,
): Promise<Array<CrankEvent & { batteryId: Id | null; captureRev: number | null; captureRevSource: CaptureRevSource | null }>> {
  const rows = await (await db()).getAllAsync<CrankRow>(
    'SELECT * FROM crank_events WHERE device_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?',
    [deviceId, sinceSeq, limit]);
  return rows.map(syncCrank);
}

const syncCrank = (r: CrankRow) => ({
  ...rowToCrank(r), batteryId: r.battery_id ?? null,
  captureRev: r.capture_rev ?? null, captureRevSource: r.capture_rev_source ?? null,
});

/**
 * The re-keyed cranks (seq < 0), for the cloud push: they sit below every seq
 * watermark, so the incremental push past 'cranks' can never reach them.
 */
export async function listRekeyedCranksForSync(
  deviceId: string,
): Promise<Array<CrankEvent & { batteryId: Id | null; captureRev: number | null; captureRevSource: CaptureRevSource | null }>> {
  const rows = await (await db()).getAllAsync<CrankRow>(
    'SELECT * FROM crank_events WHERE device_id = ? AND seq < 0 ORDER BY seq DESC', [deviceId]);
  return rows.map(syncCrank);
}

/**
 * Stamp a crank's capture revision (plan 4.3; B3.3 is the caller).
 *
 * ⚠️ AND MOVE THE CRANK PUSH MARK BACK TO IT. The cranks mark is a seq: a crank
 * already mirrored is never re-sent, so a revision inferred later (from the
 * firmware timeline, for every record older firmware never stamped) would sit
 * on this phone for ever and the mirror would keep NULL. Lowering the mark to
 * seq - 1 re-sends this crank and the ones after it on the next push - an
 * upsert, so harmless - and never raises a mark another push has set.
 * Returns true when a crank row was updated.
 */
export async function setCaptureRev(
  deviceId: string, seq: number, rev: number | null, source: CaptureRevSource | null,
): Promise<boolean> {
  if (rev != null && (!Number.isInteger(rev) || rev < 0 || rev > 15)) throw new Error('capture_rev must be an integer 0..15');
  if (source != null && source !== 'record' && source !== 'timeline') throw new Error("capture_rev_source must be 'record' or 'timeline'");
  if ((rev == null) !== (source == null)) throw new Error('capture_rev and capture_rev_source are set together');
  const d = await db();
  const res = await d.runAsync(
    `UPDATE crank_events SET capture_rev = ?, capture_rev_source = ?
      WHERE device_id = ? AND seq = ? AND (capture_rev IS NOT ? OR capture_rev_source IS NOT ?)`,
    [rev, source, deviceId, seq, rev, source]);
  // A re-keyed crank (seq < 0) is not behind the seq mark: the push re-sends
  // every re-key whose revision the mirror lacks (sync.ts pushRekeyedCranks).
  if (res.changes > 0 && seq >= 0) {
    await d.runAsync(
      `UPDATE sync_state SET watermark = ?, updated_at = ?
        WHERE scope = 'cranks' AND device_id = ? AND watermark > ?`,
      [Math.max(0, seq - 1), nowS(), deviceId, Math.max(0, seq - 1)]);
  }
  return res.changes > 0;
}

/**
 * The capture revisions a cloud pull brought, written only where this phone
 * has none: the phone that stamped a crank knows at least as much as the
 * mirror (local wins, as for every measurement). No push mark moves - these
 * rows came FROM the mirror.
 */
export async function adoptPulledCaptureRevs(
  deviceId: string,
  rows: Array<{ seq: number; epoch_s?: number | null; capture_rev?: number | null; capture_rev_source?: string | null }>,
): Promise<number> {
  const xs = rows.filter((r) => r.capture_rev != null && Number.isInteger(r.capture_rev)
    && (r.capture_rev_source === 'record' || r.capture_rev_source === 'timeline'));
  if (!xs.length) return 0;
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    for (const r of xs) {
      const res = await d.runAsync(
        // ⚠️ AND ONLY ONTO THE SAME START. After a renumbering the phone can
        // hold a DIFFERENT crank under the mirror row's key (crankKey.ts), and
        // a revision is a fact about one capture. The epoch is copied verbatim
        // between phone and mirror, so the same crank matches exactly. (A
        // caller that passes no epoch_s at all gets the old key-only match.)
        `UPDATE crank_events SET capture_rev = ?, capture_rev_source = ?
          WHERE device_id = ? AND seq = ? AND capture_rev IS NULL AND (? = 0 OR epoch_s IS ?)`,
        [r.capture_rev!, r.capture_rev_source!, deviceId, r.seq, r.epoch_s === undefined ? 0 : 1, r.epoch_s ?? null]);
      n += res.changes;
    }
  });
  return n;
}

/**
 * Vehicles deleted here that the cloud has not been told about yet.
 *
 * ⚠️ WITHOUT THIS A DELETE IS UNDONE BY THE NEXT SYNC. pullEverything restores
 * every remote vehicle whose id it does not hold locally, filtered on
 * `deleted_at is null`. When this was written nothing in the app wrote
 * deleted_at, so removing a vehicle deleted it from the phone, the next pull
 * recreated it from the mirror, and the user watched it come back. The
 * current build's push DOES write it - sync.ts, the tombstone consumer, sets
 * `deleted_at` on the cloud row for every id pendingTombstones() returns and
 * then clears the tombstone - which is why two of the mirror's vehicles carry
 * it today. Offline-first means the deletion has to be durable locally and
 * pushed when there is a connection, exactly like a measurement; this row is
 * the durable part. Nothing in the UI produces one since Delete became
 * Archive, and that is deliberate: the consumer is kept so the two existing
 * cloud tombstones keep their meaning.
 */
export async function tombstoneVehicle(vehicleId: Id): Promise<void> {
  await (await db()).runAsync(
    `INSERT INTO sync_state (scope,device_id,watermark,updated_at) VALUES ('__deleted__',?,0,?)
     ON CONFLICT(scope,device_id) DO UPDATE SET updated_at = excluded.updated_at`,
    [vehicleId, Math.floor(Date.now() / 1000)]);
}

export async function pendingTombstones(): Promise<string[]> {
  const rows = await (await db()).getAllAsync<{ device_id: string }>(
    "SELECT device_id FROM sync_state WHERE scope = '__deleted__'");
  return rows.map((r) => r.device_id);
}

export async function clearTombstone(vehicleId: Id): Promise<void> {
  await (await db()).runAsync(
    "DELETE FROM sync_state WHERE scope = '__deleted__' AND device_id = ?", [vehicleId]);
}

/** Which cranks on this device already have a stored waveform. */
export async function waveformSeqs(deviceId: string): Promise<Set<number>> {
  const rows = await (await db()).getAllAsync<{ seq: number }>(
    'SELECT seq FROM waveforms WHERE device_id = ?', [deviceId]);
  return new Set(rows.map((r) => r.seq));
}

/**
 * A previously-commissioned battery with this barcode.
 *
 * ⚠️ THIS IS THE WHOLE "SCAN TO FILL IN THE SPECS" FEATURE, AND IT HAS TO BE,
 * because no public database maps a battery barcode to its ratings. The codes
 * printed on car batteries are manufacturer- or retailer-internal; there is no
 * lookup to call. What IS reliable is that the same SKU scans the same code, so
 * the second battery of a given type fills itself in from the first one the
 * owner typed. Promising a lookup we cannot perform would be worse than typing.
 */
export async function batteryByBarcode(code: string): Promise<BatteryRow | null> {
  return (await db()).getFirstAsync<BatteryRow>(
    `SELECT * FROM batteries WHERE barcode_raw = ?
      ORDER BY installed_at DESC NULLS LAST, created_at DESC LIMIT 1`, [code]);
}

/**
 * Write rollups restored from the cloud.
 *
 * ⚠️ INSERT OR IGNORE, LIKE EVERY OTHER RESTORE PATH. A rollup computed locally
 * from raw samples is better evidence than one that has been through a mirror -
 * it was derived from the readings this phone actually holds - so a pull must
 * never overwrite one. `n` is NOT NULL locally and the mirror may carry null
 * for it (the push used to fabricate 1), so a restored row that cannot say how
 * many samples it summarises records 0 rather than a made-up count.
 */
export async function insertRollups(
  deviceId: string,
  rows: Array<{ hour_s: number; v_min: number | null; v_max: number | null; v_avg: number | null;
                a_min?: number | null; a_max?: number | null;
                a_avg: number | null; temp_avg: number | null; soc_avg: number | null; n?: number | null }>,
): Promise<number> {
  if (!rows.length) return 0;
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    for (const r of rows) {
      const res = await d.runAsync(
        `INSERT OR IGNORE INTO sample_rollups
           (device_id,hour_s,v_min,v_max,v_avg,a_min,a_max,a_avg,temp_avg,soc_avg,n)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        // ⚠️ a_min/a_max WERE HARDCODED null HERE TOO, so a restore threw away
        // the current envelope the mirror had just handed back. And `n ?? 0`
        // claims the hour summarised ZERO samples - the same fabrication the
        // push comment rejects `1` for. The cloud column is not null, so a
        // real count always arrives; the fallback stays only because the local
        // column is NOT NULL and a malformed row must not abort the restore.
        [deviceId, r.hour_s, r.v_min, r.v_max, r.v_avg,
         r.a_min ?? null, r.a_max ?? null, r.a_avg,
         r.temp_avg, r.soc_avg, r.n ?? 0]);
      n += res.changes;
    }
  });
  return n;
}

/* ---------------------- raw estimator state (v8) ------------------------ */

export interface EstimatorStateRow {
  device_id: string; read_at: number; anchored: number;
  trip_chg_as: number | null; trip_dsg_as: number | null;
  gains_chg: string | null; gains_dsg: string | null;
  last_ocv_volts: number | null; last_ocv_temp_c: number | null;
  last_ocv_epoch: number | null; last_ocv_rested_s: number | null;
  state_saved_at: number | null; reboots: number | null; rated_cca: number | null;
  ocv_method: number | null; ocv_v0: number | null; ocv_v1: number | null;
  ocv_v2: number | null; ocv_extrapolated: number | null;
  park_as: number | null; park_seconds: number | null;
  park_rest_as: number | null; park_rest_seconds: number | null;
  park_open: number | null;
  /* ---- v16, firmware 0.28 ------------------------------------------------ *
   * All null from a 0.22-0.27 board and from every row written before the
   * column existed. capacity_ah is the Ah the coulomb counter was scaled to;
   * park_rest_net says whether park_rest_as is a signed net integral (1) or
   * the earlier rectified one (0), which are not comparable; flags is RawState
   * byte 2 and LOCAL ONLY; min_free_heap is the heap low-water mark. */
  capacity_ah: number | null; park_rest_net: number | null;
  flags: number | null; min_free_heap: number | null;
  /* v20, firmware 0.30.0: storage health. All null from older boards. */
  fs_free_blocks?: number | null; fs_free_min_blocks?: number | null; waves_stored?: number | null;
  last_save_result?: number | null; saves_refused?: number | null;
  /**
   * v22. anchor_byte is RawState byte 1 exactly as decodeRawState returned it
   * (anchorByte): 0/1 from boards before 0.34.0, anchored | kind << 1 | age << 2
   * from 0.34.0. NULL = not decoded. firmware is devices.firmware at write time.
   */
  anchor_byte?: number | null; firmware?: string | null;
}

/**
 * Record one reading of the device's raw accumulators.
 *
 * ⚠️ INSERT OR REPLACE ON (device_id, read_at). A sync that runs twice in the
 * same second must not double the series — which matters because the series is
 * the thing an algorithm gets re-derived from, and a duplicated sample would
 * weight that second twice in any fit.
 */
/**
 * The 0.28 RawState fields, as the wire lane's decoder will add them to
 * RawEstimatorState (contract: capacityAh bytes 73-74, flags byte 2,
 * parkRestIsNet = byte2 bit1, minFreeHeap bytes 100-103). Optional here so
 * this compiles against today's contract and a 0.22-0.27 frame, which has
 * none of them, stores NULL.
 */
type RawEstimatorState028 = RawEstimatorState & {
  capacityAh?: number | null;
  parkRestIsNet?: boolean | null;
  flags?: number | null;
  minFreeHeap?: number | null;
};

/** A decoded byte, or null: anchorByte is optional on RawEstimatorState and must never become 0 by default. */
const byteOrNull = (v: unknown): number | null =>
  (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255 ? v : null);

export async function recordEstimatorState(
  deviceId: string, r: RawEstimatorState028, readAt = nowS(),
): Promise<void> {
  await (await db()).runAsync(
    `INSERT OR REPLACE INTO estimator_state
       (device_id,read_at,anchored,trip_chg_as,trip_dsg_as,gains_chg,gains_dsg,
        last_ocv_volts,last_ocv_temp_c,last_ocv_epoch,last_ocv_rested_s,
        state_saved_at,reboots,rated_cca,
        ocv_method,ocv_v0,ocv_v1,ocv_v2,ocv_extrapolated,
        park_as,park_seconds,park_rest_as,park_rest_seconds,park_open,
        capacity_ah,park_rest_net,flags,min_free_heap,
        fs_free_blocks,fs_free_min_blocks,waves_stored,last_save_result,saves_refused,
        anchor_byte,firmware)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,
             (SELECT firmware FROM devices WHERE device_id = ?))`,
    [deviceId, readAt, r.anchored ? 1 : 0, r.tripChgAs, r.tripDsgAs,
     JSON.stringify(r.gainsChg), JSON.stringify(r.gainsDsg),
     r.lastOcvVolts, r.lastOcvTempC, r.lastOcvEpoch, r.lastOcvRestedS,
     r.stateSavedAt, r.reboots, r.ratedCca,
     r.ocvMethod, r.ocvV0, r.ocvV1, r.ocvV2, r.ocvExtrapolated,
     r.parkAs, r.parkSeconds, r.parkRestAs, r.parkRestSeconds,
     r.parkOpen == null ? null : (r.parkOpen ? 1 : 0),
     // ⚠️ null, NOT 0, FOR EVERY ABSENT FIELD. 0 Ah is "not reported" on the
     // wire and would otherwise read as a zero-capacity battery; a rectified
     // (pre-0.28) park integral and an unknown one are different facts, and
     // the parasitic verdict must be able to tell them apart. flags is the raw
     // byte and 0 is a real value there, so it is stored as given.
     r.capacityAh ?? null,
     r.parkRestIsNet == null ? null : (r.parkRestIsNet ? 1 : 0),
     r.flags ?? null,
     r.minFreeHeap ?? null,
     r.storage?.freeBlocks ?? null, r.storage?.freeMinBlocks ?? null, r.storage?.wavesStored ?? null,
     r.storage?.lastSaveResult ?? null, r.storage?.savesRefused ?? null,
     // v22: byte 1 as DECODED (B1.4: take it from decodeRawState's output, never
     // from withRawStateMeaning over an edited state), and the board's firmware.
     byteOrNull(r.anchorByte), deviceId]
  );
}

/**
 * The highest reboot count this phone has ever recorded for the board, or null.
 *
 * ⚠️ MAX, NOT LATEST. estimator_state is keyed by read time and a cloud pull
 * can land an older row after a newer one, so "the most recent row" is not
 * reliably the most recent reading. The counter only ever climbs on the
 * device, so the maximum is the honest answer and cannot be walked backwards
 * by an out-of-order mirror - which matters because a spuriously LOW value
 * here makes every sync look like a reboot and refetch the whole log.
 */
export async function maxRebootsSeen(deviceId: string): Promise<number | null> {
  const r = await (await db()).getFirstAsync<{ n: number | null }>(
    'SELECT MAX(reboots) AS n FROM estimator_state WHERE device_id = ?', [deviceId]);
  return r?.n ?? null;
}

/** The newest reading of the board's accumulators, or null. */
export async function latestEstimatorState(deviceId: string): Promise<EstimatorStateRow | null> {
  const r = await (await db()).getFirstAsync<EstimatorStateRow>(
    'SELECT * FROM estimator_state WHERE device_id = ? ORDER BY read_at DESC LIMIT 1',
    [deviceId]);
  return r ?? null;
}

export async function listEstimatorState(
  deviceId: string, sinceEpoch = 0, limit = 5000,
): Promise<EstimatorStateRow[]> {
  return (await db()).getAllAsync<EstimatorStateRow>(
    `SELECT * FROM estimator_state WHERE device_id = ? AND read_at >= ?
      ORDER BY read_at ASC LIMIT ?`, [deviceId, sinceEpoch, limit]);
}

/**
 * Every resting-voltage reading the board has published, once each.
 *
 * ⚠️ estimator_state IS A SERIES OF READS, NOT OF READINGS. The board holds
 * its last reading and every sync re-reads it, so one reading appears on
 * hundreds of rows; (last_ocv_epoch, ocv_method) is the reading. A 65-minute
 * reading and the 12-hour one that supersedes it share the epoch of neither,
 * so both survive the grouping.
 */
export async function listBoardOcv(deviceId: string): Promise<BoardOcv[]> {
  // E45: `firmware` is the one recorded at the reading's FIRST read - SQLite takes a bare column from the row
  // MIN() picked when the query has exactly one MIN/MAX aggregate. It decides what a 12-hour reading's
  // rested_s means (restReadings.quietClockReading: quiet time from 0.47.0).
  return (await db()).getAllAsync<BoardOcv>(
    `SELECT last_ocv_epoch AS epoch_s, ocv_method AS method, last_ocv_volts AS volts,
            last_ocv_temp_c AS temp_c, COALESCE(last_ocv_rested_s, 0) AS rested_s,
            ocv_v0 AS v0, ocv_v1 AS v1, ocv_v2 AS v2, ocv_extrapolated AS extrapolated,
            MIN(read_at) AS first_read, firmware
       FROM estimator_state
      WHERE device_id = ? AND last_ocv_epoch > 0 AND last_ocv_volts IS NOT NULL
      GROUP BY last_ocv_epoch, ocv_method
      ORDER BY last_ocv_epoch DESC`, [deviceId]);
}

/**
 * What the board was holding at each read, per uptime: the evidence for
 * whether it measured a rest and published nothing, or lost the result
 * (domain/restReadings.ts fateOf).
 */
export async function listBoardOcvReads(deviceId: string): Promise<BoardRead[]> {
  // E45 (review R-RC A-1): RUNS of consecutive reads, not one group per (reboots, ocv_epoch) - from firmware 0.47.0
  // an uptime can go back to holding no reading (a withdrawal), and one group of every empty read would span the
  // whole uptime. restReadings.readRuns collapses them and picks the run's firmware by version, not by string.
  const rows = await (await db()).getAllAsync<BoardReadRow>(
    `SELECT reboots, COALESCE(last_ocv_epoch, 0) AS ocv_epoch, read_at, firmware
       FROM estimator_state
      WHERE device_id = ?
      ORDER BY read_at`, [deviceId]);
  return readRuns(rows);
}

/** Everything not yet mirrored, for the cloud push. */
export async function estimatorStateForSync(deviceId: string, sinceEpoch = 0)
  : Promise<EstimatorStateRow[]> {
  return listEstimatorState(deviceId, sinceEpoch);
}

/**
 * Restore readings from the mirror, a batch at a time.
 *
 * ⚠️ INSERT OR IGNORE: a reading this phone made is better evidence than the
 * mirror's copy of one, so a restore never overwrites a local row. One
 * transaction per batch, because the pull used to issue one autocommit INSERT
 * per row and a 5000-row restore was 5000 fsyncs. `flags`, `anchor_byte` and
 * `firmware` reach the cloud from 20261021000000 and come back with it; every
 * column a mirror row may lack is `?? null`, because a row written before its
 * migration simply has no such key - null, not 0.
 */
export async function insertCloudEstimatorStates(rows: EstimatorStateRow[]): Promise<number> {
  if (!rows.length) return 0;
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    for (const r of rows) {
      const res = await d.runAsync(
        `INSERT OR IGNORE INTO estimator_state
           (device_id,read_at,anchored,trip_chg_as,trip_dsg_as,gains_chg,gains_dsg,
            last_ocv_volts,last_ocv_temp_c,last_ocv_epoch,last_ocv_rested_s,
            state_saved_at,reboots,rated_cca,
            ocv_method,ocv_v0,ocv_v1,ocv_v2,ocv_extrapolated,
            park_as,park_seconds,park_rest_as,park_rest_seconds,park_open,
            capacity_ah,park_rest_net,min_free_heap,
            fs_free_blocks,fs_free_min_blocks,waves_stored,last_save_result,saves_refused,
            flags,anchor_byte,firmware)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [r.device_id, r.read_at, r.anchored, r.trip_chg_as, r.trip_dsg_as,
         r.gains_chg, r.gains_dsg, r.last_ocv_volts, r.last_ocv_temp_c,
         r.last_ocv_epoch, r.last_ocv_rested_s, r.state_saved_at, r.reboots, r.rated_cca,
         r.ocv_method, r.ocv_v0, r.ocv_v1, r.ocv_v2, r.ocv_extrapolated,
         r.park_as ?? null, r.park_seconds ?? null,
         r.park_rest_as ?? null, r.park_rest_seconds ?? null,
         // The mirror image of the push: Supabase hands back a real boolean and
         // SQLite stores 1/0. `?? null` on the rest because a row written before
         // 20260927120000 simply has no such key.
         r.park_open == null ? null : (r.park_open ? 1 : 0),
         r.capacity_ah ?? null,
         r.park_rest_net == null ? null : (r.park_rest_net ? 1 : 0),
         r.min_free_heap ?? null,
         r.fs_free_blocks ?? null, r.fs_free_min_blocks ?? null, r.waves_stored ?? null,
         r.last_save_result ?? null, r.saves_refused ?? null,
         // v22 / 20261021000000: absent from a mirror row written before it, so null.
         r.flags ?? null, byteOrNull(r.anchor_byte), r.firmware ?? null]
      );
      n += res.changes;
    }
  });
  return n;
}

/* ------------------------ device calibration (v16) ----------------------- */

export interface DeviceCalibrationRow {
  device_id: string; read_at: number;
  calibrated_at: number | null; volts_calibrated: number | null; zeroed: number | null;
  zero_temp_c: number | null; shunt_micro_ohm: number | null;
  v_gain_ppm: number | null; v_offset_uv: number | null;
  /** 0.28+ only (Config byte 30 bit7); NULL from an older board. */
  zero_counts: number | null; crc_proven: number | null; crc_enforced: number | null;
  crc_bad: number | null; reinits: number | null;
  /**
   * v22, firmware 0.34.0+ (Config bytes 36-37 and byte 28 bits 3-5, only when
   * byte 30 carries FIELDS_PRESENT and ITC_REPORTED). NULL = not reported,
   * never 0 or false. Optional so a row literal from before v22 type-checks.
   */
  itc_counts_per_c?: number | null; shunt_verified?: number | null;
  zero_forced?: number | null; self_current_set?: number | null;
  /**
   * v25, firmware 0.47.0+ (Status byte 5, read with the Config this row
   * records): the `cal temp` trim, degC ADDED to every temperature the board
   * reports. NULL = not reported; 0 = reported, no trim.
   */
  temp_trim_c?: number | null;
}

/**
 * The 0.28 Config fields, as the wire lane's decodeConfig will add them to
 * DeviceConfig (bytes 30-35, read only when byte 30 bit7 FIELDS_PRESENT is
 * set). Optional here so this compiles against today's contract, and a
 * 0.22-0.27 frame stores NULL for all of them.
 */
type DeviceConfig028 = DeviceConfig & {
  adcFlagsPresent?: boolean;
  crcProven?: boolean | null; crcEnforced?: boolean | null;
  reinits?: number | null; crcBad?: number | null; zeroCounts?: number | null;
};

/**
 * One snapshot of the board's calibration registers, taken on every Config
 * read.
 *
 * ⚠️ A TIME SERIES, NOT A CURRENT-VALUE ROW. devices.zeroed caches the one bit
 * the parked-draw verdict needs; this keeps everything the frame says - when
 * the zero was taken and at what temperature (the offset drifts ~5 mA/degC
 * from it), the shunt and trims, and on 0.28 the ADC's reinit and CRC counters
 * and the zero in raw counts - so a sample or a crank can be traced to the
 * calibration state it was taken under. That provenance is what makes a
 * current figure defensible rather than plausible. INSERT OR REPLACE on
 * (device_id, read_at): a re-read in the same second is idempotent.
 */
export async function recordDeviceCalibration(
  deviceId: string, cfg: DeviceConfig028, readAt = nowS(), tempTrimC: number | null = null,
): Promise<void> {
  const b = (v: boolean | null | undefined) => (v == null ? null : (v ? 1 : 0));
  await (await db()).runAsync(
    `INSERT OR REPLACE INTO device_calibration
       (device_id,read_at,calibrated_at,volts_calibrated,zeroed,zero_temp_c,shunt_micro_ohm,
        v_gain_ppm,v_offset_uv,zero_counts,crc_proven,crc_enforced,crc_bad,reinits,
        itc_counts_per_c,shunt_verified,zero_forced,self_current_set,temp_trim_c)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [deviceId, readAt, cfg.calibratedAt, b(cfg.voltsCalibrated), b(cfg.zeroed), cfg.zeroTempC,
     cfg.shuntMicroOhm, cfg.vGainPpm, cfg.vOffsetUv,
     cfg.zeroCounts ?? null, b(cfg.crcProven), b(cfg.crcEnforced), cfg.crcBad ?? null, cfg.reinits ?? null,
     // v22: decodeConfig leaves all four null unless the board reported them.
     cfg.itcCountsPerC != null && Number.isFinite(cfg.itcCountsPerC) ? cfg.itcCountsPerC : null,
     b(cfg.shuntVerified), b(cfg.zeroForced), b(cfg.selfCurrentSet),
     tempTrimC != null && Number.isFinite(tempTrimC) ? tempTrimC : null]
  );
}

/** The newest calibration snapshot for a board, or null if Config was never read. */
export async function latestDeviceCalibration(deviceId: string): Promise<DeviceCalibrationRow | null> {
  return (await db()).getFirstAsync<DeviceCalibrationRow>(
    'SELECT * FROM device_calibration WHERE device_id = ? ORDER BY read_at DESC LIMIT 1', [deviceId]);
}

/**
 * Calibration snapshots past `sinceReadAt` (exclusive), oldest first, for the
 * cloud push. Oldest first and paged so a partial push still advances its
 * watermark, as every other series does.
 */
export async function deviceCalibrationForSync(
  deviceId: string, sinceReadAt = 0, limit = 5000,
): Promise<DeviceCalibrationRow[]> {
  return (await db()).getAllAsync<DeviceCalibrationRow>(
    `SELECT device_id,read_at,calibrated_at,volts_calibrated,zeroed,zero_temp_c,shunt_micro_ohm,
            v_gain_ppm,v_offset_uv,zero_counts,crc_proven,crc_enforced,crc_bad,reinits,
            itc_counts_per_c,shunt_verified,zero_forced,self_current_set,temp_trim_c
       FROM device_calibration WHERE device_id = ? AND read_at > ? ORDER BY read_at ASC LIMIT ?`,
    [deviceId, sinceReadAt, limit]);
}

/**
 * Calibration snapshots restored from the mirror (20261021000000 makes the
 * table a two-way series). INSERT OR IGNORE on (device_id, read_at): a
 * snapshot this phone read is better evidence than the mirror's copy of it.
 * Booleans arrive as Postgres booleans and are stored 1/0; a column a mirror
 * row lacks is NULL ("not reported"), never 0 or false.
 */
export async function insertCloudCalibrations(rows: Array<Record<string, any>>): Promise<number> {
  if (!rows.length) return 0;
  const d = await db();
  const b = (v: unknown) => (v == null ? null : (v ? 1 : 0));
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  let n = 0;
  await inTransaction(async () => {
    for (const r of rows) {
      if (typeof r.device_id !== 'string' || !Number.isFinite(Number(r.read_at))) continue;
      const res = await d.runAsync(
        `INSERT OR IGNORE INTO device_calibration
           (device_id,read_at,calibrated_at,volts_calibrated,zeroed,zero_temp_c,shunt_micro_ohm,
            v_gain_ppm,v_offset_uv,zero_counts,crc_proven,crc_enforced,crc_bad,reinits,
            itc_counts_per_c,shunt_verified,zero_forced,self_current_set,temp_trim_c)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [r.device_id, Number(r.read_at), num(r.calibrated_at), b(r.volts_calibrated), b(r.zeroed),
         num(r.zero_temp_c), num(r.shunt_micro_ohm), num(r.v_gain_ppm), num(r.v_offset_uv),
         num(r.zero_counts), b(r.crc_proven), b(r.crc_enforced), num(r.crc_bad), num(r.reinits),
         num(r.itc_counts_per_c), b(r.shunt_verified), b(r.zero_forced), b(r.self_current_set),
         num(r.temp_trim_c)]);
      n += res.changes;
    }
  });
  return n;
}

/** Every snapshot for a board, oldest first: the export's calibration.csv. */
export async function listDeviceCalibration(deviceId: string): Promise<DeviceCalibrationRow[]> {
  return deviceCalibrationForSync(deviceId, -1, 1_000_000);
}

/* --------------------------- location (v10) ----------------------------- */

export interface LocationPoint {
  device_id: string; epoch_s: number; lat: number; lng: number;
  accuracy_m: number | null; speed_mps: number | null; altitude_m: number | null;
}

/**
 * ⚠️ INSERT OR REPLACE ON (device_id, epoch_s). The watcher can fire twice in
 * one second on a fast fix, and a duplicated point draws a zero-length segment
 * that the distance sum counts and the renderer divides by.
 */
export async function recordLocation(
  deviceId: string,
  p: { epochS: number; lat: number; lng: number;
       accuracyM?: number | null; speedMps?: number | null; altitudeM?: number | null },
): Promise<void> {
  await (await db()).runAsync(
    `INSERT OR REPLACE INTO location_points
       (device_id,epoch_s,lat,lng,accuracy_m,speed_mps,altitude_m)
     VALUES (?,?,?,?,?,?,?)`,
    [deviceId, p.epochS, p.lat, p.lng,
     p.accuracyM ?? null, p.speedMps ?? null, p.altitudeM ?? null]
  );
}

export async function listLocations(
  deviceId: string, fromEpoch: number, toEpoch: number,
): Promise<LocationPoint[]> {
  return (await db()).getAllAsync<LocationPoint>(
    `SELECT * FROM location_points
      WHERE device_id = ? AND epoch_s BETWEEN ? AND ?
      ORDER BY epoch_s ASC`, [deviceId, fromEpoch, toEpoch]);
}

/**
 * Restore fixes from the mirror, a batch in one transaction. INSERT OR IGNORE,
 * like every other restore path: a fix this phone took stands over the
 * mirror's copy of it.
 */
export async function insertCloudLocations(rows: LocationPoint[]): Promise<number> {
  if (!rows.length) return 0;
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    for (const p of rows) {
      const res = await d.runAsync(
        `INSERT OR IGNORE INTO location_points
           (device_id,epoch_s,lat,lng,accuracy_m,speed_mps,altitude_m)
         VALUES (?,?,?,?,?,?,?)`,
        [p.device_id, p.epoch_s, p.lat, p.lng, p.accuracy_m ?? null, p.speed_mps ?? null, p.altitude_m ?? null]);
      n += res.changes;
    }
  });
  return n;
}

/**
 * Link transitions for the cloud push.
 *
 * ⚠️ BOUNDED, BECAUSE A FLAPPING LINK IS EXACTLY WHEN THIS FILLS UP. The table
 * gains a row per up and per down, so the drive that most needs pushing is the
 * one with the most rows. 5000 is about a fortnight of ordinary use and several
 * hours of a link that cannot hold, and the newest are the ones worth having.
 */
/**
 * ⚠️ SINCE-BOUNDED AND OLDEST FIRST, OR THE PUSH STARVES. This selected the
 * NEWEST 5000 with no lower bound: every sync re-sent the same five thousand
 * rows, and on a link that flapped for long enough the rows beyond them were
 * never sent at all, because the window was pinned to the newest and nothing
 * advanced it. `epoch_s > since` with the oldest first means a partial push
 * still moves the watermark, and the next run picks up where it stopped.
 */
export async function linkEventsForSync(deviceId: string, sinceEpoch = 0, limit = 5000):
    Promise<(Omit<LinkEventRow, 'event'> & { device_id: string; event: string })[]> {
  return (await db()).getAllAsync(
    `SELECT device_id, ${LINK_COLS} FROM link_events
      WHERE device_id = ? AND epoch_s > ? AND ${LINK_ONLY} ORDER BY epoch_s ASC LIMIT ?`, [deviceId, sinceEpoch, limit]);
}

/* ------------------------ held routes (v26, E45) ------------------------ */

export type RouteHoldVerdict = 'pending' | 'car' | 'not-car';

export interface RouteHoldRow {
  id: string; device_id: string; from_s: number; to_s: number; verdict: RouteHoldVerdict;
  reason: string | null; created_at: number; closed_at: number | null; decided_at: number | null;
  /** The evidence a log verdict was made on (lib/routeHolds evidenceKey); null until judged. */
  evidence_key: string | null;
  /** v27 (E48): the session's driving fixes, and those made with the board heard; null on a hold closed before v27. */
  driving_fixes: number | null;
  linked_driving_fixes: number | null;
  /** How many fixes it holds (counted, not stored). */
  fixes: number;
}

/**
 * A fix of a session that has not heard its board's engine (E45): held aside
 * under its session's hold, which grows to cover it. INSERT OR REPLACE on
 * (hold_id, epoch_s), as recordLocation, for the same reason.
 */
export async function recordHeldLocation(
  holdId: string, deviceId: string,
  p: { epochS: number; lat: number; lng: number;
       accuracyM?: number | null; speedMps?: number | null; altitudeM?: number | null },
): Promise<void> {
  const d = await db();
  await d.runAsync(
    `INSERT OR REPLACE INTO route_held_fixes
       (hold_id,device_id,epoch_s,lat,lng,accuracy_m,speed_mps,altitude_m)
     VALUES (?,?,?,?,?,?,?,?)`,
    [holdId, deviceId, p.epochS, p.lat, p.lng, p.accuracyM ?? null, p.speedMps ?? null, p.altitudeM ?? null]);
  await d.runAsync(
    `INSERT INTO route_holds (id,device_id,from_s,to_s,verdict,created_at) VALUES (?,?,?,?,'pending',?)
     ON CONFLICT(id) DO UPDATE SET from_s = MIN(route_holds.from_s, excluded.from_s),
                                   to_s = MAX(route_holds.to_s, excluded.to_s)`,
    [holdId, deviceId, p.epochS, p.epochS, nowS()]);
}

const HOLD_COLS = `h.id, h.device_id, h.from_s, h.to_s, h.verdict, h.reason, h.created_at, h.closed_at, h.decided_at,
  h.evidence_key, h.driving_fixes, h.linked_driving_fixes,
  (SELECT COUNT(*) FROM route_held_fixes f WHERE f.hold_id = h.id) AS fixes`;

export async function getRouteHold(id: string): Promise<RouteHoldRow | null> {
  return (await db()).getFirstAsync<RouteHoldRow>(`SELECT ${HOLD_COLS} FROM route_holds h WHERE h.id = ?`, [id]);
}

/** A board's holds, oldest first; with `verdict`, only those. */
export async function listRouteHolds(deviceId: string, verdict?: RouteHoldVerdict): Promise<RouteHoldRow[]> {
  return (await db()).getAllAsync<RouteHoldRow>(
    `SELECT ${HOLD_COLS} FROM route_holds h WHERE h.device_id = ? AND (? IS NULL OR h.verdict = ?) ORDER BY h.from_s ASC`,
    [deviceId, verdict ?? null, verdict ?? null]);
}

/**
 * The session behind a hold has ended (its first end is kept). `hint`: what
 * the live link suggested (left without the car), kept for the diary only -
 * the verdict stays the log's. No hold, no-op.
 */
export async function closeRouteHold(
  id: string, at = nowS(), hint: string | null = null,
  session: { drivingFixes: number; linkedDrivingFixes: number } | null = null,
): Promise<void> {
  // E48: what the session knew about the board, kept with the first close (an app-initiated close after it knows less).
  await (await db()).runAsync(
    `UPDATE route_holds SET closed_at = COALESCE(closed_at, ?), reason = COALESCE(reason, ?),
       driving_fixes = COALESCE(driving_fixes, ?), linked_driving_fixes = COALESCE(linked_driving_fixes, ?) WHERE id = ?`,
    [at, hint, session?.drivingFixes ?? null, session?.linkedDrivingFixes ?? null, id]);
}

/** A hold's own fixes, ascending (E48: judged against the board's log and the other fixes under it). */
export async function listHeldFixes(holdId: string): Promise<LocationPoint[]> {
  return (await db()).getAllAsync<LocationPoint>(
    `SELECT device_id, epoch_s, lat, lng, accuracy_m, speed_mps, altitude_m FROM route_held_fixes
      WHERE hold_id = ? ORDER BY epoch_s ASC`, [holdId]);
}

/**
 * E48: a hold released from the board's log alone, re-judged by the rule that needs this phone in the car. 'not-car':
 * revoked - its copies in location_points stay (nothing is deleted) and the route-refusal annotation hides them
 * everywhere; 'car': confirmed, `reason` now the new rule's, so it is not judged again. Only a 'car' hold changes.
 */
export async function rejudgeReleasedRouteHold(
  id: string, verdict: 'car' | 'not-car', reason: string, at = nowS(),
): Promise<boolean> {
  const res = await (await db()).runAsync(
    `UPDATE route_holds SET verdict = ?, reason = ?, decided_at = ? WHERE id = ? AND verdict = 'car'`,
    [verdict, reason, at, id]);
  return res.changes > 0;
}

/**
 * The board's log says not the car's ('not-car'), or no longer says so
 * ('pending'), on the evidence `evidenceKey`. The fixes stay where they are
 * and are never shown or pushed while not-car. A hold already released ('car')
 * is left as it is.
 */
export async function judgeRouteHold(
  id: string, verdict: 'not-car' | 'pending', reason: string, evidenceKey: string, at = nowS(),
): Promise<boolean> {
  const res = await (await db()).runAsync(
    `UPDATE route_holds SET verdict = ?, reason = ?, evidence_key = ?, decided_at = ?
      WHERE id = ? AND verdict <> 'car'`, [verdict, reason, evidenceKey, at, id]);
  return res.changes > 0;
}

/**
 * The car's: its held fixes become the board's route (INSERT OR IGNORE, so a
 * fix already stored for that second - another phone's - stands). From
 * pending, or from a not-car the board's changed log has overturned. Returns
 * how many were copied and the earliest one, for the push watermark; null when
 * the hold was already the car's.
 */
export async function releaseRouteHold(id: string, reason: string, at = nowS(), evidenceKey: string | null = null):
    Promise<{ copied: number; fromS: number } | null> {
  const d = await db();
  let out: { copied: number; fromS: number } | null = null;
  await inTransaction(async () => {
    const h = await d.getFirstAsync<{ from_s: number; verdict: string }>(
      'SELECT from_s, verdict FROM route_holds WHERE id = ?', [id]);
    if (!h || h.verdict === 'car') return;
    const res = await d.runAsync(
      `INSERT OR IGNORE INTO location_points (device_id,epoch_s,lat,lng,accuracy_m,speed_mps,altitude_m)
       SELECT device_id,epoch_s,lat,lng,accuracy_m,speed_mps,altitude_m FROM route_held_fixes WHERE hold_id = ?`, [id]);
    await d.runAsync(`UPDATE route_holds SET verdict = 'car', reason = ?, decided_at = ?, evidence_key = ? WHERE id = ?`,
      [reason, at, evidenceKey, id]);
    out = { copied: res.changes, fromS: h.from_s };
  });
  return out;
}

export async function locationsForSync(deviceId: string, sinceEpoch = 0): Promise<LocationPoint[]> {
  return (await db()).getAllAsync<LocationPoint>(
    `SELECT * FROM location_points WHERE device_id = ? AND epoch_s > ? ORDER BY epoch_s ASC`,
    [deviceId, sinceEpoch]);
}

/* ----------------------------- app events ------------------------------ */

/**
 * 'trip' (E42): the route recorder's own lifecycle - a drive's route started (engine signal or geofence), ended
 * (with its fix count), the parked-spot geofence armed or moved, a start refused for permission. Free text in
 * public.app_events (no CHECK), so no migration.
 */
export type AppEventCategory = 'board' | 'connection' | 'sync' | 'cloud' | 'firmware' | 'app' | 'trip';
export type AppEventSeverity = 'error' | 'warning' | 'info';

export interface AppEventRow {
  id: Id;
  epoch_ms: number;
  category: AppEventCategory;
  severity: AppEventSeverity;
  code: string;
  message: string;
  detail: string | null;
  device_id: string | null;
  js_build: number | null;
  firmware: string | null;
}

const APP_EVENT_COLS = 'id,epoch_ms,category,severity,code,message,detail,device_id,js_build,firmware';

/** Retention for app_events: whichever bound is hit first. */
export const APP_EVENT_KEEP_DAYS = 90;
export const APP_EVENT_KEEP_ROWS = 5000;

export async function insertAppEvent(e: AppEventRow): Promise<void> {
  await (await db()).runAsync(
    `INSERT OR IGNORE INTO app_events (${APP_EVENT_COLS}) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [e.id, e.epoch_ms, e.category, e.severity, e.code, e.message, e.detail, e.device_id, e.js_build, e.firmware]);
}

/**
 * The same insert, synchronously, for a FATAL JS exception: the process may
 * be gone before an awaited write resolves. Only possible once the database
 * is already open (openedDb), and only where expo-sqlite offers runSync.
 * Returns false when it could not write synchronously; the caller then falls
 * back to the async insert and hopes.
 */
export function insertAppEventSync(e: AppEventRow): boolean {
  const d = openedDb as (SQLite.SQLiteDatabase & { runSync?: (sql: string, params: unknown[]) => unknown }) | null;
  if (!d || typeof d.runSync !== 'function') return false;
  d.runSync(
    `INSERT OR IGNORE INTO app_events (${APP_EVENT_COLS}) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [e.id, e.epoch_ms, e.category, e.severity, e.code, e.message, e.detail, e.device_id, e.js_build, e.firmware]);
  return true;
}

/** Newest first, for the Problems & events screen. */
export async function listAppEvents(limit = 1000): Promise<AppEventRow[]> {
  return (await db()).getAllAsync<AppEventRow>(
    `SELECT ${APP_EVENT_COLS} FROM app_events ORDER BY epoch_ms DESC LIMIT ?`, [limit]);
}

/**
 * listAppEvents(limit) filtered to one device, in SQLite: the same rows as
 * `(await listAppEvents(limit)).filter((e) => e.device_id === deviceId)`, without carrying every other
 * row over the bridge (state/fleetHealth.ts deviceTimeline, which every refresh and crank screen runs).
 */
export async function listAppEventsOfDevice(deviceId: string, limit = 1000): Promise<AppEventRow[]> {
  return (await db()).getAllAsync<AppEventRow>(
    `SELECT * FROM (SELECT ${APP_EVENT_COLS} FROM app_events ORDER BY epoch_ms DESC LIMIT ?) WHERE device_id = ? ORDER BY epoch_ms DESC`,
    [limit, deviceId]);
}

/**
 * E47: one board's engine events with epoch_ms in [fromMs, toMs], oldest first - a phone hearing its engine stop and
 * stay stopped, or hearing it running (lib/engineEvents.ts) - for a drive's end (domain/driveEnd.ts).
 */
export async function listEngineEvents(deviceId: string, fromMs: number, toMs: number):
  Promise<Pick<AppEventRow, 'epoch_ms' | 'code'>[]> {
  return (await db()).getAllAsync<Pick<AppEventRow, 'epoch_ms' | 'code'>>(
    `SELECT epoch_ms, code FROM app_events
      WHERE device_id = ? AND code IN ('board.engine_off_heard', 'trip.started_engine') AND epoch_ms BETWEEN ? AND ?
      ORDER BY epoch_ms ASC`,
    [deviceId, fromMs, toMs]);
}

/** A stamp over listEngineEvents' rows, for a screen's reload key (lib/boardInputs.ts). */
export async function engineEventStamp(deviceId: string, fromMs: number, toMs: number): Promise<string> {
  const r = await (await db()).getFirstAsync<Record<string, number | null>>(
    `SELECT COUNT(*) n, TOTAL(epoch_ms) s FROM app_events
      WHERE device_id = ? AND code IN ('board.engine_off_heard', 'trip.started_engine') AND epoch_ms BETWEEN ? AND ?`,
    [deviceId, fromMs, toMs]);
  return ['n', 's'].map((k) => r?.[k] ?? '').join(':');
}

/** Oldest first past a watermark, for the cloud push (sync.ts pushAppEvents). */
export async function appEventsForSync(sinceMs = 0, limit = 5000): Promise<AppEventRow[]> {
  return (await db()).getAllAsync<AppEventRow>(
    `SELECT ${APP_EVENT_COLS} FROM app_events WHERE epoch_ms > ? ORDER BY epoch_ms ASC LIMIT ?`,
    [sinceMs, limit]);
}

/**
 * Every 'up'/'down' row for every device since `sinceEpoch`, newest first,
 * with its device id. The Problems & events timeline reads this beside
 * app_events.
 */
export async function listAllLinkEvents(sinceEpoch: number, limit = 2000):
  Promise<(LinkEventRow & { device_id: string })[]> {
  return (await db()).getAllAsync<LinkEventRow & { device_id: string }>(
    `SELECT device_id, ${LINK_COLS} FROM link_events
      WHERE epoch_s >= ? AND ${LINK_ONLY} ORDER BY epoch_s DESC LIMIT ?`, [sinceEpoch, limit]);
}

/**
 * Bound the table: older than APP_EVENT_KEEP_DAYS, or beyond the newest
 * APP_EVENT_KEEP_ROWS. Returns rows deleted.
 */
export async function pruneAppEvents(nowMs = Date.now()): Promise<number> {
  const d = await db();
  const cutoff = nowMs - APP_EVENT_KEEP_DAYS * 86_400_000;
  const a = await d.runAsync('DELETE FROM app_events WHERE epoch_ms < ?', [cutoff]);
  const b = await d.runAsync(
    `DELETE FROM app_events WHERE id NOT IN
       (SELECT id FROM app_events ORDER BY epoch_ms DESC LIMIT ?)`, [APP_EVENT_KEEP_ROWS]);
  return (a.changes ?? 0) + (b.changes ?? 0);
}

/* ---------------------- history pulled from the cloud --------------------- */

/**
 * link_events another phone recorded, from the cloud (build 41). INSERT OR
 * IGNORE on the local key, so a row this phone already holds is untouched.
 */
export async function insertPulledLinkEvents(rows: Array<{
  device_id: string; epoch_s: number; event: LinkEvent; reason: string | null;
  reset_reason: number | null; uptime_ms: number | null; crash_flags: number | null;
  loop_phase: number | null; ble_phase: number | null; sampler_phase: number | null;
  bulk_op: number | null; exc_pc: number | null; ds_since_connect: number | null; ds_since_bulk: number | null;
}>): Promise<number> {
  if (!rows.length) return 0;
  const d = await db();
  let n = 0;
  for (const r of rows) {
    const res = await d.runAsync(
      `INSERT OR IGNORE INTO link_events
         (device_id,epoch_s,event,reason,reset_reason,uptime_ms,crash_flags,loop_phase,ble_phase,
          sampler_phase,bulk_op,exc_pc,ds_since_connect,ds_since_bulk)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [r.device_id, r.epoch_s, r.event, r.reason, r.reset_reason, r.uptime_ms, r.crash_flags,
       r.loop_phase, r.ble_phase, r.sampler_phase, r.bulk_op, r.exc_pc, r.ds_since_connect, r.ds_since_bulk]);
    n += res.changes ?? 0;
  }
  return n;
}

/** app_events another phone recorded, from the cloud (build 41). INSERT OR IGNORE on id. */
export async function insertPulledAppEvents(rows: AppEventRow[]): Promise<number> {
  let n = 0;
  for (const r of rows) {
    const before = await (await db()).getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM app_events WHERE id = ?', [r.id]);
    if (before && before.n > 0) continue;
    await insertAppEvent(r);
    n++;
  }
  return n;
}

/**
 * The reboot counter as each sync read it, oldest first, for the Problems &
 * events "restarted N times while not connected" entry.
 */
export async function rebootReadings(sinceEpoch: number): Promise<Array<{ device_id: string; read_at: number; reboots: number }>> {
  return (await db()).getAllAsync<{ device_id: string; read_at: number; reboots: number }>(
    `SELECT device_id, read_at, reboots FROM estimator_state
      WHERE read_at >= ? AND reboots IS NOT NULL ORDER BY device_id, read_at ASC`, [sinceEpoch]);
}

/* ------------------------ data annotations (v22) ------------------------ */

/**
 * ⚠️ THIS TABLE IS RETRACTED, NEVER DELETED. Nothing in src/ issues a DELETE
 * against it except resetAll (the whole local cache, unreachable from the UI)
 * and removeDemoData (the simulator's own rows); __tests__/dataQuality.test.ts
 * scans for any other. The cloud table has no delete policy at all.
 */
type AnnotationDbRow = Omit<DqAnnotation, 'params' | 'kind'> & { kind: string; params: string | null };

const SOURCES = DQ_SOURCES;

function parseParams(s: string | null): Record<string, unknown> | null {
  if (s == null) return null;
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

function fromAnnotationRow(r: AnnotationDbRow): DqAnnotation {
  return { ...r, kind: r.kind as DqAnnotation['kind'], params: parseParams(r.params) };
}

/** The one gate every annotation write passes. Throws, so a bad row is a bug report, not a silent row. */
function checkAnnotation(a: DqAnnotation): void {
  const problem = annotationProblem(a);
  if (problem) throw new Error(problem);
}

/**
 * Insert an annotation, or update the one with its id.
 *
 * ⚠️ A WRITER ONLY EVER UPDATES ITS OWN SOURCE'S ROW. A detector re-running over
 * a fault an analyst or the owner already recorded under the same id changes
 * nothing, so a detector can never rewrite a human judgement.
 * ⚠️ AND NOTHING UN-RETRACTS. retracted_at is untouched by an update: a
 * detector that finds the same fault again does not overturn the owner's
 * retraction. A correction is a new annotation.
 * ⚠️ AND AN UNCHANGED ROW IS NOT REWRITTEN. updated_at is the push watermark, so
 * re-running every detector over the same window sends nothing.
 * Returns true when a row was inserted or changed.
 */
export async function upsertAnnotation(a: DqAnnotation): Promise<boolean> {
  checkAnnotation(a);
  const params = a.params == null ? null : JSON.stringify(a.params);
  const res = await (await db()).runAsync(
    `INSERT INTO data_annotations
       (id,device_id,kind,from_s,to_s,source,detector,detector_version,params,note,retracted_at,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       to_s = excluded.to_s, detector = excluded.detector, detector_version = excluded.detector_version,
       params = excluded.params, note = excluded.note, updated_at = excluded.updated_at
     WHERE data_annotations.source = excluded.source
       AND (data_annotations.to_s IS NOT excluded.to_s
            OR data_annotations.detector IS NOT excluded.detector
            OR data_annotations.detector_version IS NOT excluded.detector_version
            OR data_annotations.params IS NOT excluded.params
            OR data_annotations.note IS NOT excluded.note)`,
    [a.id, a.device_id, a.kind, a.from_s, a.to_s, a.source, a.detector, a.detector_version,
     params, a.note, a.retracted_at, a.created_at, a.updated_at]);
  return res.changes > 0;
}

/**
 * E48: the record that a route released under a board was another car's (routeAttribution ROUTE_REFUSAL_KIND),
 * written into data_annotations so the normal annotation push carries it to the cloud and every phone. Not a
 * data-quality kind, so it has its own gate here instead of annotationProblem: that kind, a 'detector' row from
 * judgeHeldRoute, the plain deterministic id, integer epochs, and a list of [epoch_s, fixKey]. INSERT OR IGNORE: a refusal already
 * stored - or retracted by the owner - is never rewritten. Returns true when it was inserted.
 */
export async function insertRouteRefusal(a: DqAnnotation): Promise<boolean> {
  const fixes = a.params?.fixes;
  if ((a.kind as string) !== ROUTE_REFUSAL_KIND || a.source !== 'detector' || a.detector !== ROUTE_REFUSAL_DETECTOR
      || a.id !== expectedAnnotationId(a) || !Number.isInteger(a.from_s) || a.to_s == null || !Number.isInteger(a.to_s)
      || a.to_s < a.from_s || !Array.isArray(fixes) || !fixes.length
      // [epoch_s, fixKey] each - never a position (E48 review: an annotation is not location data).
      || !fixes.every((f) => Array.isArray(f) && f.length === 2 && Number.isInteger(f[0]) && Number.isInteger(f[1]))) {
    throw new Error('not a route refusal');
  }
  const res = await (await db()).runAsync(
    `INSERT OR IGNORE INTO data_annotations
       (id,device_id,kind,from_s,to_s,source,detector,detector_version,params,note,retracted_at,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [a.id, a.device_id, a.kind, a.from_s, a.to_s, a.source, a.detector, a.detector_version,
     JSON.stringify(a.params), a.note, null, a.created_at, a.updated_at]);
  return res.changes > 0;
}

/**
 * Insert unless the id exists, whatever that row says: the seeding path, so a
 * known fault that was retracted (or edited) on this phone stays as it is.
 */
export async function insertAnnotationIfAbsent(a: DqAnnotation): Promise<boolean> {
  checkAnnotation(a);
  const res = await (await db()).runAsync(
    `INSERT OR IGNORE INTO data_annotations
       (id,device_id,kind,from_s,to_s,source,detector,detector_version,params,note,retracted_at,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [a.id, a.device_id, a.kind, a.from_s, a.to_s, a.source, a.detector, a.detector_version,
     a.params == null ? null : JSON.stringify(a.params), a.note, a.retracted_at, a.created_at, a.updated_at]);
  return res.changes > 0;
}

/**
 * A device's annotations, oldest first. With a window, only those overlapping
 * [fromS, toS] (an open one overlaps everything after its start). Retracted
 * rows are left out unless asked for - the domain queries ignore them anyway.
 */
export async function listAnnotations(
  deviceId: string,
  opts: { fromS?: number; toS?: number; includeRetracted?: boolean } = {},
): Promise<DqAnnotation[]> {
  const rows = await (await db()).getAllAsync<AnnotationDbRow>(
    `SELECT * FROM data_annotations
      WHERE device_id = ?
        AND (? IS NULL OR from_s <= ?)
        AND (? IS NULL OR to_s IS NULL OR to_s >= ?)
        AND (? = 1 OR retracted_at IS NULL)
      ORDER BY from_s ASC, id ASC`,
    [deviceId, opts.toS ?? null, opts.toS ?? null, opts.fromS ?? null, opts.fromS ?? null,
     opts.includeRetracted ? 1 : 0]);
  return rows.map(fromAnnotationRow);
}

/**
 * Retract an annotation: it stops excluding anything and stays in the record.
 * Idempotent - the first retraction's time is kept. Returns true when this
 * call retracted it.
 */
export async function retractAnnotation(id: string, at = nowS()): Promise<boolean> {
  const res = await (await db()).runAsync(
    'UPDATE data_annotations SET retracted_at = ?, updated_at = ? WHERE id = ? AND retracted_at IS NULL',
    [at, Math.max(at, nowS()), id]);
  return res.changes > 0;
}

/**
 * Annotations changed after `sinceUpdatedAt` (exclusive), oldest change first,
 * for the push. With `after`, the page continues strictly after that row in
 * (updated_at, id) order, so a caller can page through more than `limit` rows
 * that share one updated_at second (one detector run can write many) instead
 * of re-reading the same first page for ever.
 */
export async function annotationsForSync(
  deviceId: string, sinceUpdatedAt = 0, limit = 5000, after: { updated_at: number; id: string } | null = null,
): Promise<DqAnnotation[]> {
  const rows = await (await db()).getAllAsync<AnnotationDbRow>(
    after == null
      ? `SELECT * FROM data_annotations WHERE device_id = ? AND updated_at > ?
          ORDER BY updated_at ASC, id ASC LIMIT ?`
      : `SELECT * FROM data_annotations WHERE device_id = ? AND updated_at > ?
           AND (updated_at > ? OR (updated_at = ? AND id > ?))
          ORDER BY updated_at ASC, id ASC LIMIT ?`,
    after == null
      ? [deviceId, sinceUpdatedAt, limit]
      : [deviceId, sinceUpdatedAt, after.updated_at, after.updated_at, after.id, limit]);
  return rows.map(fromAnnotationRow);
}

/**
 * Annotations restored from the mirror. Last write wins on updated_at, within
 * one source (the same rule the cloud trigger applies), and a retraction from
 * anywhere is kept whatever the timestamps say: nothing un-retracts. A row
 * whose kind this build does not know is stored as it came - a newer app wrote
 * it - and every domain query ignores it.
 *
 * ⚠️ AN ANALYSIS ROW IS ORDERED BY ITS SEED VERSION FIRST. Seeds are stamped
 * with the time they were written, so a phone still on an older
 * KNOWN_ANNOTATIONS_VERSION (a fresh install running its embedded bundle
 * before the OTA applies) seeds AFTER the correction and would win on
 * updated_at, rolling every phone back. For source 'analysis' a different
 * detector_version decides - the higher one wins - and updated_at only breaks
 * a tie. The cloud trigger guard_annotation_update applies the same rule.
 */
export async function insertPulledAnnotations(rows: Array<Record<string, any>>): Promise<number> {
  if (!rows.length) return 0;
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    for (const r of rows) {
      const from = Number(r.from_s);
      if (typeof r.id !== 'string' || typeof r.device_id !== 'string' || typeof r.kind !== 'string'
          || !Number.isInteger(from) || !SOURCES.includes(r.source)
          || r.id !== expectedAnnotationId({ device_id: r.device_id, kind: r.kind, from_s: from, source: r.source,
            detector: typeof r.detector === 'string' ? r.detector : null })) continue;   // B4.6: scoped writers' ids
      const to = r.to_s == null ? null : Number(r.to_s);
      if (to != null && (!Number.isInteger(to) || to < from)) continue;
      const retracted = r.retracted_at == null ? null : Number(r.retracted_at);
      const params = r.params == null ? null : (typeof r.params === 'string' ? r.params : JSON.stringify(r.params));
      const res = await d.runAsync(
        `INSERT INTO data_annotations
           (id,device_id,kind,from_s,to_s,source,detector,detector_version,params,note,retracted_at,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           to_s = excluded.to_s, detector = excluded.detector, detector_version = excluded.detector_version,
           params = excluded.params, note = excluded.note, updated_at = excluded.updated_at,
           retracted_at = COALESCE(data_annotations.retracted_at, excluded.retracted_at)
         WHERE data_annotations.source = excluded.source
           AND CASE WHEN data_annotations.source = 'analysis'
                     AND COALESCE(excluded.detector_version, 0) <> COALESCE(data_annotations.detector_version, 0)
                    THEN COALESCE(excluded.detector_version, 0) > COALESCE(data_annotations.detector_version, 0)
                    ELSE excluded.updated_at > data_annotations.updated_at END`,
        [r.id, r.device_id, r.kind, from, to, r.source, r.detector ?? null,
         r.detector_version == null ? null : Number(r.detector_version), params, r.note ?? null,
         retracted, Number(r.created_at) || 0, Number(r.updated_at) || 0]);
      n += res.changes;
      if (retracted != null) {
        const ret = await d.runAsync(
          'UPDATE data_annotations SET retracted_at = ? WHERE id = ? AND retracted_at IS NULL', [retracted, r.id]);
        n += ret.changes;
      }
    }
  });
  return n;
}

/* ------------------------- temperature references (v22) ----------------- */

/** A battery-case temperature taken by hand (B4.3), for the lagged-temperature check (B3.5). */
export interface TempReference {
  device_id: string;
  /** When it was taken, on the phone's clock. */
  epoch_s: number;
  case_c: number;
  /** How it was taken, e.g. 'ir-thermometer', 'probe'. */
  method: string | null;
  note: string | null;
  /**
   * When this value was last written (phone clock, epoch s): the
   * last-write-wins stamp between phones and the push watermark. Set by
   * insertTempReference; 0 on a row no phone has stamped.
   */
  updated_at?: number;
}

/**
 * Record (or correct) a reference reading. Keyed (device_id, epoch_s), so a
 * correction to the same moment replaces the value; there is no delete.
 *
 * ⚠️ A CORRECTION MUST BEAT EVERY OLDER COPY, ON EVERY PHONE. updated_at is
 * stamped here (never earlier than the stored stamp), the push sends rows past
 * a watermark on it, the cloud keeps the newer stamp (guard_temp_reference_update)
 * and the pull takes a row only when its stamp is newer. Without it a phone
 * that re-sent its stale copy would overwrite a correction made on another.
 */
export async function insertTempReference(r: TempReference, at = nowS()): Promise<void> {
  if (!Number.isInteger(r.epoch_s)) throw new Error('temp reference epoch_s must be an integer epoch');
  if (!Number.isFinite(r.case_c) || r.case_c < -60 || r.case_c > 100) {
    throw new Error('temp reference case_c must be a finite temperature between -60 and 100 C');
  }
  await (await db()).runAsync(
    `INSERT INTO temp_references (device_id,epoch_s,case_c,method,note,updated_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(device_id, epoch_s) DO UPDATE SET case_c = excluded.case_c, method = excluded.method,
       note = excluded.note, updated_at = MAX(excluded.updated_at, temp_references.updated_at + 1)`,
    [r.device_id, r.epoch_s, r.case_c, r.method ?? null, r.note ?? null, at]);
}

/** A device's reference readings, oldest first. */
export async function listTempReferences(deviceId: string): Promise<TempReference[]> {
  return (await db()).getAllAsync<TempReference>(
    'SELECT device_id,epoch_s,case_c,method,note,updated_at FROM temp_references WHERE device_id = ? ORDER BY epoch_s ASC',
    [deviceId]);
}

/**
 * Reference readings the cloud does not hold yet: written on this phone since
 * they were last pushed (pushed_at is the updated_at the cloud is known to
 * have). A row restored from the cloud is never sent back, so a phone holding
 * an older copy cannot re-send it over a newer correction.
 */
export async function tempReferencesForSync(deviceId: string): Promise<TempReference[]> {
  return (await db()).getAllAsync<TempReference>(
    `SELECT device_id,epoch_s,case_c,method,note,updated_at FROM temp_references
      WHERE device_id = ? AND (pushed_at IS NULL OR updated_at > pushed_at) ORDER BY updated_at ASC, epoch_s ASC`,
    [deviceId]);
}

/** Record that the cloud now holds these rows as pushed - unless one was changed again meanwhile. */
export async function markTempReferencesPushed(rows: readonly TempReference[]): Promise<void> {
  if (!rows.length) return;
  const d = await db();
  await inTransaction(async () => {
    for (const r of rows) {
      await d.runAsync('UPDATE temp_references SET pushed_at = updated_at WHERE device_id = ? AND epoch_s = ? AND updated_at = ?',
        [r.device_id, r.epoch_s, r.updated_at ?? 0]);
    }
  });
}

/**
 * Reference readings restored from the mirror. Last write wins on updated_at
 * (the same rule as the cloud trigger): a newer correction made on another
 * phone replaces the local value, an older copy changes nothing.
 */
export async function insertPulledTempReferences(rows: Array<Record<string, any>>): Promise<number> {
  if (!rows.length) return 0;
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    for (const r of rows) {
      const t = Number(r.epoch_s), c = Number(r.case_c);
      if (typeof r.device_id !== 'string' || !Number.isInteger(t) || !Number.isFinite(c)) continue;
      const u = Number(r.updated_at);
      const res = await d.runAsync(
        `INSERT INTO temp_references (device_id,epoch_s,case_c,method,note,updated_at,pushed_at) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(device_id, epoch_s) DO UPDATE SET case_c = excluded.case_c, method = excluded.method,
           note = excluded.note, updated_at = excluded.updated_at, pushed_at = excluded.pushed_at
         WHERE excluded.updated_at > temp_references.updated_at`,
        [r.device_id, t, c, r.method ?? null, r.note ?? null, Number.isFinite(u) ? Math.trunc(u) : 0,
         Number.isFinite(u) ? Math.trunc(u) : 0]);
      n += res.changes;
    }
  });
  return n;
}

/* ------------------- E46: repairing what an older build restored ------------------- */

/**
 * ⚠️ WHY THIS EXISTS (OPEN_WORK E46). A restore writes every pulled row INSERT OR IGNORE and moves its pull marks past
 * them, so a column the restoring build did not know - or knew and left NULL - stays NULL for good: no later pull
 * reads those rows again. TestFlight build 11 runs its built-in October bundle (JS 50) for its whole first session,
 * and a user who signs in then gets a database with every crank's capture_rev, every estimator row's flags /
 * anchor_byte / firmware and every OCV row's soc_method / firmware NULL. The missing anchor_byte alone made Luke's
 * charge chart draw 95 hours the app refuses after a battery swap. The columns, from the schema history (schema.ts
 * v22 and v25, and the two JS 50 wrote NULL into although it had them):
 *   crank_events       capture_rev, capture_rev_source                      (v22)
 *   estimator_state    flags (JS 50 wrote NULL), anchor_byte, firmware      (v22)
 *   ocv_readings       soc_method (JS 50 wrote NULL), firmware              (v22)
 *   device_calibration itc_counts_per_c, shunt_verified, zero_forced, self_current_set (v22), temp_trim_c (v25)
 *   batteries          rated_cca_source, rating_standard (v22) - every pull, DB.adoptBatteryFromCloud
 *   devices            largest_free_block, min_free_heap (v25) - every pull, DB.fillDeviceNulls
 * Every fill is COALESCE(local, cloud): a value this phone holds is never replaced, and a NULL from the cloud changes
 * nothing. The rows are matched on their natural key and came FROM the cloud, so no push mark moves.
 */

/** What of a board's provenance is NULL here: the keys to ask the cloud about, per table. */
export interface NullProvenance {
  crankSeqs: number[];
  estimator: { n: number; from: number | null; to: number | null };
  ocv: { n: number; from: number | null; to: number | null };
  calibration: { n: number; from: number | null; to: number | null };
}

export async function nullProvenance(deviceId: string): Promise<NullProvenance> {
  const d = await db();
  const cranks = await d.getAllAsync<{ seq: number }>(
    'SELECT seq FROM crank_events WHERE device_id = ? AND capture_rev IS NULL ORDER BY seq', [deviceId]);
  const span = async (sql: string) => {
    const r = await d.getFirstAsync<{ n: number; lo: number | null; hi: number | null }>(sql, [deviceId]);
    return { n: r?.n ?? 0, from: r?.lo ?? null, to: r?.hi ?? null };
  };
  return {
    crankSeqs: cranks.map((c) => c.seq),
    estimator: await span(`SELECT COUNT(*) n, MIN(read_at) lo, MAX(read_at) hi FROM estimator_state
      WHERE device_id = ? AND (flags IS NULL OR anchor_byte IS NULL OR firmware IS NULL)`),
    ocv: await span(`SELECT COUNT(*) n, MIN(epoch_s) lo, MAX(epoch_s) hi FROM ocv_readings
      WHERE device_id = ? AND (soc_method IS NULL OR firmware IS NULL)`),
    calibration: await span(`SELECT COUNT(*) n, MIN(read_at) lo, MAX(read_at) hi FROM device_calibration
      WHERE device_id = ? AND (itc_counts_per_c IS NULL OR shunt_verified IS NULL OR zero_forced IS NULL
        OR self_current_set IS NULL OR temp_trim_c IS NULL)`),
  };
}

/** Fill NULL estimator provenance (flags, anchor_byte, firmware) from cloud rows. Returns rows changed. */
export async function fillEstimatorProvenance(
  deviceId: string, rows: Array<{ read_at: number; flags?: number | null; anchor_byte?: number | null; firmware?: string | null }>,
): Promise<number> {
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    for (const r of rows) {
      const flags = Number.isInteger(r.flags) ? r.flags! : null;
      const anchor = byteOrNull(r.anchor_byte);
      const fw = typeof r.firmware === 'string' ? r.firmware : null;
      if (flags == null && anchor == null && fw == null) continue;
      const res = await d.runAsync(
        `UPDATE estimator_state SET flags = COALESCE(flags, ?), anchor_byte = COALESCE(anchor_byte, ?),
                firmware = COALESCE(firmware, ?)
          WHERE device_id = ? AND read_at = ?
            AND ((flags IS NULL AND ? IS NOT NULL) OR (anchor_byte IS NULL AND ? IS NOT NULL)
              OR (firmware IS NULL AND ? IS NOT NULL))`,
        [flags, anchor, fw, deviceId, Number(r.read_at), flags, anchor, fw]);
      n += res.changes ?? 0;
    }
  });
  return n;
}

/** Fill NULL OCV provenance (soc_method, firmware) from cloud rows. Returns rows changed. */
export async function fillOcvProvenance(
  deviceId: string, rows: Array<{ epoch_s: number; soc_method?: string | null; firmware?: string | null }>,
): Promise<number> {
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    for (const r of rows) {
      const method = typeof r.soc_method === 'string' ? r.soc_method : null;
      const fw = typeof r.firmware === 'string' ? r.firmware : null;
      if (method == null && fw == null) continue;
      const res = await d.runAsync(
        `UPDATE ocv_readings SET soc_method = COALESCE(soc_method, ?), firmware = COALESCE(firmware, ?)
          WHERE device_id = ? AND epoch_s = ?
            AND ((soc_method IS NULL AND ? IS NOT NULL) OR (firmware IS NULL AND ? IS NOT NULL))`,
        [method, fw, deviceId, Number(r.epoch_s), method, fw]);
      n += res.changes ?? 0;
    }
  });
  return n;
}

/** Fill NULL calibration provenance (the v22 Config fields and the v25 trim) from cloud rows. Returns rows changed. */
export async function fillCalibrationProvenance(deviceId: string, rows: Array<Record<string, any>>): Promise<number> {
  const d = await db();
  const b = (v: unknown) => (v == null ? null : (v ? 1 : 0));
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  let n = 0;
  await inTransaction(async () => {
    for (const r of rows) {
      const vals = [num(r.itc_counts_per_c), b(r.shunt_verified), b(r.zero_forced), b(r.self_current_set), num(r.temp_trim_c)];
      if (vals.every((v) => v == null)) continue;
      const res = await d.runAsync(
        `UPDATE device_calibration SET itc_counts_per_c = COALESCE(itc_counts_per_c, ?),
                shunt_verified = COALESCE(shunt_verified, ?), zero_forced = COALESCE(zero_forced, ?),
                self_current_set = COALESCE(self_current_set, ?), temp_trim_c = COALESCE(temp_trim_c, ?)
          WHERE device_id = ? AND read_at = ?
            AND ((itc_counts_per_c IS NULL AND ? IS NOT NULL) OR (shunt_verified IS NULL AND ? IS NOT NULL)
              OR (zero_forced IS NULL AND ? IS NOT NULL) OR (self_current_set IS NULL AND ? IS NOT NULL)
              OR (temp_trim_c IS NULL AND ? IS NOT NULL))`,
        [...vals, deviceId, Number(r.read_at), ...vals]);
      n += res.changes ?? 0;
    }
  });
  return n;
}

/**
 * ⚠️ E46: THE CLOUD'S EARLIER PAIRING TIME, ADOPTED BEFORE THE PUSH (sync.ts adoptCloudMeta). The devices push sends
 * created_at on every sync and runs before the pull, so the pull's earliest-wins rule (upsertDevice) only ever saw
 * this device's own value: a board row holding a restore's later stamp overwrote the mirror's original every sync,
 * and never healed. Only ever earlier; a row this device does not hold is left to the pull. True when it changed.
 */
export async function adoptDeviceCreatedAt(deviceId: string, created: number | null | undefined): Promise<boolean> {
  if (created == null || !Number.isFinite(created)) return false;
  const r = await (await db()).runAsync(
    'UPDATE devices SET created_at = ? WHERE device_id = ? AND (created_at IS NULL OR ? < created_at)',
    [created, deviceId, created]);
  return (r.changes ?? 0) > 0;
}

/** The v25 heap columns a pull can fill where this phone holds NULL (never over a value). True when one changed. */
export async function fillDeviceNulls(
  deviceId: string, cloud: { largest_free_block?: number | null; min_free_heap?: number | null },
): Promise<boolean> {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const lfb = num(cloud.largest_free_block);
  const mfh = num(cloud.min_free_heap);
  if (lfb == null && mfh == null) return false;
  const res = await (await db()).runAsync(
    `UPDATE devices SET largest_free_block = COALESCE(largest_free_block, ?), min_free_heap = COALESCE(min_free_heap, ?)
      WHERE device_id = ? AND ((largest_free_block IS NULL AND ? IS NOT NULL) OR (min_free_heap IS NULL AND ? IS NOT NULL))`,
    [lfb, mfh, deviceId, lfb, mfh]);
  return (res.changes ?? 0) > 0;
}

/**
 * The newest updated_at among the pull marks other than `except` - when anything last pulled on this install. A build
 * that pulls stamps every pull mark it moves (setSyncWatermark), including a build that knows nothing of E46.
 */
export async function newestPullMarkStamp(except: string): Promise<number> {
  const r = await (await db()).getFirstAsync<{ t: number | null }>(
    "SELECT MAX(updated_at) t FROM sync_state WHERE scope LIKE 'pull:%' AND scope != ?", [except]);
  return r?.t ?? 0;
}

/** updated_at of one sync_state row (0 when absent). */
export async function syncStateStamp(scope: string, deviceId = ''): Promise<number> {
  const r = await (await db()).getFirstAsync<{ updated_at: number }>(
    'SELECT updated_at FROM sync_state WHERE scope = ? AND device_id = ?', [scope, deviceId]);
  return r?.updated_at ?? 0;
}

/** Clear one scope for every device (the repair marks, when another build has pulled since). */
export async function clearSyncScope(scope: string): Promise<void> {
  await (await db()).runAsync('DELETE FROM sync_state WHERE scope = ?', [scope]);
}
