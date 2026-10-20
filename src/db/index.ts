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
import type { BoardOcv, BoardRead } from '../domain/restReadings';
import { CONNECTION_PRAGMAS, MIGRATIONS } from './schema';
import { PLAUSIBLE_EPOCH_FLOOR, MIN_PLAUSIBLE_VOLTS, hourFloor } from '../domain/plausibility';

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
    'SELECT * FROM vehicles WHERE archived_at IS NULL ORDER BY created_at ASC'
  );
}

/** Active and archived together, for sync and for anything that must see all. */
export async function listAllVehicles(): Promise<VehicleRow[]> {
  return (await db()).getAllAsync<VehicleRow>('SELECT * FROM vehicles ORDER BY created_at ASC');
}

export async function getVehicle(id: Id): Promise<VehicleRow | null> {
  return (await db()).getFirstAsync<VehicleRow>('SELECT * FROM vehicles WHERE id = ?', [id]);
}

export async function createVehicle(v: Partial<VehicleRow> & { name: string }): Promise<Id> {
  const id = v.id ?? newId();
  const t = nowS();
  await (await db()).runAsync(
    `INSERT INTO vehicles (id,name,make,model,year,vin,plate,color,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [id, v.name, v.make ?? null, v.model ?? null, v.year ?? null, v.vin ?? null, v.plate ?? null, v.color ?? null, t, t]
  );
  return id;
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
    'SELECT * FROM vehicles WHERE archived_at IS NOT NULL ORDER BY archived_at DESC'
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
  | 'clock_epoch_s' | 'clock_uptime_ms' | 'free_heap' | 'last_error_code' | 'zeroed'>>;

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
 */
export async function upsertDevice(d: DeviceUpsert): Promise<void> {
  const t = nowS();
  await (await db()).runAsync(
    `INSERT INTO devices (device_id,vehicle_id,label,firmware,hardware,transport,peripheral_id,last_seen_at,
                          clock_epoch_s,clock_uptime_ms,free_heap,last_error_code,zeroed,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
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
       zeroed          = COALESCE(excluded.zeroed, devices.zeroed)`,
    [d.device_id, d.vehicle_id ?? null, d.label ?? null, d.firmware ?? null, d.hardware ?? null,
     d.transport ?? 'ble', d.peripheral_id ?? null, d.last_seen_at ?? t,
     d.clock_epoch_s ?? null, d.clock_uptime_ms ?? null, d.free_heap ?? null,
     d.last_error_code ?? null, d.zeroed ?? null, t]
  );
}

export async function listDevices(): Promise<DeviceRow[]> {
  return (await db()).getAllAsync<DeviceRow>('SELECT * FROM devices ORDER BY created_at ASC');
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
      WHERE d.device_id = ? AND v.archived_at IS NULL AND d.replaced_at IS NULL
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
): Promise<void> {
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

export async function createBattery(b: Partial<BatteryRow> & { vehicle_id: Id }): Promise<Id> {
  const id = b.id ?? newId();
  const t = nowS();
  await (await db()).runAsync(
    `INSERT INTO batteries (id,vehicle_id,device_id,chemistry,rated_cca,rated_ah,reserve_capacity_min,
      group_size,brand,part_number,barcode_raw,date_code,manufactured_at,installed_at,removed_at,
      baseline_resistance,baseline_source,notes,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, b.vehicle_id, b.device_id ?? null, b.chemistry ?? Chemistry.Flooded,
     b.rated_cca ?? null, b.rated_ah ?? null, b.reserve_capacity_min ?? null,
     b.group_size ?? null, b.brand ?? null, b.part_number ?? null, b.barcode_raw ?? null,
     b.date_code ?? null, b.manufactured_at ?? null, b.installed_at ?? t, null,
     b.baseline_resistance ?? null, b.baseline_source ?? null, b.notes ?? null, t, t]
  );
  return id;
}

export async function updateBattery(id: Id, patch: Partial<BatteryRow>): Promise<void> {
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

/* ----------------------------- crank events ---------------------------- */

export async function maxCrankSeq(deviceId: string): Promise<number> {
  const r = await (await db()).getFirstAsync<{ m: number | null }>(
    'SELECT MAX(seq) AS m FROM crank_events WHERE device_id = ?', [deviceId]
  );
  return r?.m ?? 0;
}

/**
 * Store downloaded cranks, each attributed to `battery` only if its time
 * allows - see attributeCrank. The battery may be given as
 * `{ id, startEpoch }` (startEpoch from attributionStart) or, for callers not
 * yet passing a boundary, as a bare id, which is treated as "no boundary" -
 * the pre-fix behaviour, correct for a vehicle's first battery and for the
 * cloud pull, where the row already carries its own battery_id.
 */
export async function insertCranks(
  deviceId: string,
  battery: Id | { id: Id; startEpoch: number | null } | null,
  events: CrankEvent[],
): Promise<number> {
  if (!events.length) return 0;
  const bat = typeof battery === 'string' ? { id: battery, startEpoch: null } : battery;
  const d = await db();
  let n = 0;
  await inTransaction(async () => {
    for (const e of events) {
      const batteryId = bat ? attributeCrank(e.epochS, bat.id, bat.startEpoch) : null;
      const res = await d.runAsync(
        `INSERT OR IGNORE INTO crank_events
         (device_id,seq,battery_id,epoch_s,uptime_ms,v_rest,v_min,i_peak,duration_ms,r_int,cca_est,temp_c,sample_count,flags,bucket_ms,pre_points,v_max,i_max,i_at_vmin,t_vmin_ms,t_ipeak_ms,t_recover_ms,t_catch_ms)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [deviceId, e.seq, batteryId, e.epochS ?? null, e.uptimeMs, e.vRest, e.vMin, e.iPeak,
         e.durationMs, e.rInt, e.ccaEst, e.tempC ?? null, e.sampleCount, e.flags,
         e.bucketMs ?? null, e.prePoints ?? 0,
         e.vMax ?? null, e.iMax ?? null, e.iAtVmin ?? null,
         e.tVminMs ?? null, e.tIpeakMs ?? null, e.tRecoverMs ?? null, e.tCatchMs ?? null]
      );
      n += res.changes;
    }
  });
  return n;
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
}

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

/**
 * The newest n sequence numbers this device has on the phone, highest first.
 * The board's flash ring keeps twelve waveforms (kMaxCranksOnDisk, firmware
 * Store.h), so `recentCrankSeqs(id, 12)` is "every trace still fetchable" -
 * what the sync compares against the traces it already holds, so a download
 * that failed once is asked for again while the board still has it.
 */
export async function recentCrankSeqs(deviceId: string, n: number): Promise<number[]> {
  const rows = await (await db()).getAllAsync<{ seq: number }>(
    'SELECT seq FROM crank_events WHERE device_id = ? ORDER BY seq DESC LIMIT ?', [deviceId, n]);
  return rows.map((r) => r.seq);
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
  deviceId: string, event: LinkEvent, reason: string | null = null, epochS = nowS(),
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
      WHERE device_id = ? AND epoch_s BETWEEN ? AND ? ORDER BY epoch_s ASC`,
    [deviceId, sinceEpoch, untilEpoch]
  );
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
    for (const s of samples) {
      const res = await d.runAsync(
        'INSERT OR IGNORE INTO samples (device_id,epoch_s,volts,amps,temp_c,soc) VALUES (?,?,?,?,?,?)',
        [deviceId, s.epochS, s.volts, s.amps, s.tempC, s.soc]
      );
      n += res.changes;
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
 * Fold raw samples into hourly buckets and drop raw rows older than the
 * retention window. Without this a device logging every minute accumulates half
 * a million rows a year and the history charts get slower every week.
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
 */
export async function rollupAndPrune(deviceId: string, retainDays = 14): Promise<void> {
  const d = await db();
  const hourCut = hourFloor(nowS() - retainDays * 86400);
  await d.runAsync(
    `INSERT INTO sample_rollups (device_id,hour_s,v_min,v_max,v_avg,a_min,a_max,a_avg,temp_avg,soc_avg,n)
     SELECT device_id, (epoch_s/3600)*3600, MIN(volts), MAX(volts), AVG(volts),
            MIN(amps), MAX(amps), AVG(amps), AVG(temp_c), AVG(soc), COUNT(*)
     FROM samples WHERE device_id = ? AND epoch_s < ? AND epoch_s >= ? AND volts >= ?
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
 * still on the phone (rollupAndPrune keeps 14 days; older hours are in the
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
 * ⚠️ SCOPED TO ONE VEHICLE AND CALLED ONLY WITH THE KINDS THAT WERE ACTUALLY
 * EVALUATED. Passing an empty list for a vehicle whose device is absent would
 * resolve everything about it - a monitor out of range would silently clear
 * every warning it had raised.
 */
export async function resolveMissingAlerts(vehicleId: Id, stillFiring: string[]): Promise<number> {
  const d = await db();
  const r = await d.runAsync(sqlResolveMissing(stillFiring.length),
    [nowS(), vehicleId, ...stillFiring]);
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
                     'sync_state', 'device_calibration', 'app_events']) {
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
    DELETE FROM batteries; DELETE FROM devices; DELETE FROM vehicles;`);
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
   * Which OCV -> SoC curve produced `soc` ('bci-v1' from 2026-10-01). A stored
   * soc is what the app told the user at the time and is never recomputed, so
   * without this every row written before the curve changed is ambiguous.
   * NULL = written before the column existed, i.e. the superseded line. LOCAL
   * ONLY: the cloud keeps soc as the method at write time.
   */
  soc_method: string | null;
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
       socMethod?: string | null },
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
  await d.runAsync(
    `INSERT OR REPLACE INTO ocv_readings (device_id,epoch_s,volts,temp_c,soc,rested_s,soc_method)
     VALUES (?,?,?,?,?,?,?)`,
    [deviceId, r.epochS, r.volts, r.tempC, r.soc, r.restedS, r.socMethod ?? null]);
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
 */
export async function resetSyncWatermarks(): Promise<void> {
  await (await db()).runAsync('DELETE FROM sync_state');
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
): Promise<Array<CrankEvent & { batteryId: Id | null }>> {
  const rows = await (await db()).getAllAsync<CrankRow>(
    'SELECT * FROM crank_events WHERE device_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?',
    [deviceId, sinceSeq, limit]);
  return rows.map((r) => ({ ...rowToCrank(r), batteryId: r.battery_id ?? null }));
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
        fs_free_blocks,fs_free_min_blocks,waves_stored,last_save_result,saves_refused)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
     r.storage?.lastSaveResult ?? null, r.storage?.savesRefused ?? null]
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
  return (await db()).getAllAsync<BoardOcv>(
    `SELECT last_ocv_epoch AS epoch_s, ocv_method AS method, last_ocv_volts AS volts,
            last_ocv_temp_c AS temp_c, COALESCE(last_ocv_rested_s, 0) AS rested_s,
            ocv_v0 AS v0, ocv_v1 AS v1, ocv_v2 AS v2, ocv_extrapolated AS extrapolated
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
  return (await db()).getAllAsync<BoardRead>(
    `SELECT reboots, COALESCE(last_ocv_epoch, 0) AS ocv_epoch,
            MIN(read_at) AS first_read, MAX(read_at) AS last_read
       FROM estimator_state
      WHERE device_id = ?
      GROUP BY reboots, COALESCE(last_ocv_epoch, 0)`, [deviceId]);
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
 * per row and a 5000-row restore was 5000 fsyncs. `flags` is local only and is
 * never taken from the cloud; the three 0.28 columns the cloud does carry are
 * `?? null`, because a row written before 20261001121000 simply has no such
 * key - null, not 0.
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
            fs_free_blocks,fs_free_min_blocks,waves_stored,last_save_result,saves_refused)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
         r.last_save_result ?? null, r.saves_refused ?? null]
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
  deviceId: string, cfg: DeviceConfig028, readAt = nowS(),
): Promise<void> {
  const b = (v: boolean | null | undefined) => (v == null ? null : (v ? 1 : 0));
  await (await db()).runAsync(
    `INSERT OR REPLACE INTO device_calibration
       (device_id,read_at,calibrated_at,volts_calibrated,zeroed,zero_temp_c,shunt_micro_ohm,
        v_gain_ppm,v_offset_uv,zero_counts,crc_proven,crc_enforced,crc_bad,reinits)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [deviceId, readAt, cfg.calibratedAt, b(cfg.voltsCalibrated), b(cfg.zeroed), cfg.zeroTempC,
     cfg.shuntMicroOhm, cfg.vGainPpm, cfg.vOffsetUv,
     cfg.zeroCounts ?? null, b(cfg.crcProven), b(cfg.crcEnforced), cfg.crcBad ?? null, cfg.reinits ?? null]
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
            v_gain_ppm,v_offset_uv,zero_counts,crc_proven,crc_enforced,crc_bad,reinits
       FROM device_calibration WHERE device_id = ? AND read_at > ? ORDER BY read_at ASC LIMIT ?`,
    [deviceId, sinceReadAt, limit]);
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
      WHERE device_id = ? AND epoch_s > ? ORDER BY epoch_s ASC LIMIT ?`, [deviceId, sinceEpoch, limit]);
}

export async function locationsForSync(deviceId: string, sinceEpoch = 0): Promise<LocationPoint[]> {
  return (await db()).getAllAsync<LocationPoint>(
    `SELECT * FROM location_points WHERE device_id = ? AND epoch_s > ? ORDER BY epoch_s ASC`,
    [deviceId, sinceEpoch]);
}

/* ----------------------------- app events ------------------------------ */

export type AppEventCategory = 'board' | 'connection' | 'sync' | 'cloud' | 'firmware' | 'app';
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
      WHERE epoch_s >= ? ORDER BY epoch_s DESC LIMIT ?`, [sinceEpoch, limit]);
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
