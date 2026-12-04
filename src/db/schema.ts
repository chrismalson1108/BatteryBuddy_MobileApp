/**
 * Local SQLite schema.
 *
 * Shaped so that the same rows map one-to-one onto Postgres tables if/when the
 * optional Supabase mirror is switched on — the sync layer is then a column
 * copy rather than a translation. Hence text UUID primary keys everywhere and
 * epoch-second integers rather than SQLite date strings.
 *
 * KEY MODELLING DECISION — `batteries` is a HISTORY, not a property of the
 * vehicle. Replacing a battery inserts a new row and stamps `removed_at` on the
 * old one. Crank events reference the battery that was installed at the time, so
 * a replacement starts a clean health record instead of averaging a new battery
 * against a dead one's data.
 */

/**
 * Set once per connection, OUTSIDE the migration list.
 *
 * ⚠️ IT CANNOT LIVE IN A MIGRATION, BECAUSE MIGRATIONS RUN IN A TRANSACTION.
 * SQLite refuses `PRAGMA journal_mode = WAL` inside one - "cannot change into
 * wal mode from within a transaction" - so leaving it in v1 meant the FIRST
 * migration threw on every fresh install, db() rejected, and the app could
 * never open its database. Shipped in JS build 32 and caught in the iOS
 * simulator on a clean install; existing phones were unaffected only because
 * they are already past v1 and never re-run it.
 *
 * It is a connection setting rather than a schema change, so asserting it on
 * every open is both correct and idempotent - and it now applies to databases
 * created before it existed, which the migration form never did.
 */
export const CONNECTION_PRAGMAS = 'PRAGMA journal_mode = WAL;';

export const MIGRATIONS: string[] = [
  /* v1 */ `
  CREATE TABLE IF NOT EXISTS vehicles (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    make         TEXT,
    model        TEXT,
    year         INTEGER,
    vin          TEXT,
    plate        TEXT,
    color        TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS devices (
    device_id      TEXT PRIMARY KEY,
    vehicle_id     TEXT REFERENCES vehicles(id) ON DELETE SET NULL,
    label          TEXT,
    firmware       TEXT,
    hardware       TEXT,
    transport      TEXT NOT NULL DEFAULT 'ble',
    peripheral_id  TEXT,
    last_seen_at   INTEGER,
    -- Device uptime is monotonic but has no epoch. We store the phone's wall
    -- clock at a known uptime so past crank events can be dated after the fact.
    clock_epoch_s  INTEGER,
    clock_uptime_ms INTEGER,
    created_at     INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_devices_vehicle ON devices(vehicle_id);

  CREATE TABLE IF NOT EXISTS batteries (
    id                  TEXT PRIMARY KEY,
    vehicle_id          TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
    device_id           TEXT REFERENCES devices(device_id) ON DELETE SET NULL,
    chemistry           INTEGER NOT NULL DEFAULT 0,
    rated_cca           INTEGER,
    rated_ah            INTEGER,
    reserve_capacity_min INTEGER,
    group_size          TEXT,
    brand               TEXT,
    part_number         TEXT,
    barcode_raw         TEXT,
    date_code           TEXT,
    manufactured_at     INTEGER,
    installed_at        INTEGER,
    removed_at          INTEGER,
    -- Internal resistance measured at commissioning. The anchor the whole SoH
    -- calculation is judged against; null means we fall back to the rated CCA.
    baseline_resistance REAL,
    baseline_source     TEXT,
    notes               TEXT,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_batteries_vehicle ON batteries(vehicle_id, removed_at);

  CREATE TABLE IF NOT EXISTS crank_events (
    device_id    TEXT NOT NULL,
    seq          INTEGER NOT NULL,
    battery_id   TEXT REFERENCES batteries(id) ON DELETE SET NULL,
    epoch_s      INTEGER,
    uptime_ms    INTEGER,
    v_rest       REAL NOT NULL,
    v_min        REAL NOT NULL,
    i_peak       REAL NOT NULL,
    duration_ms  INTEGER,
    r_int        REAL,
    cca_est      INTEGER,
    temp_c       REAL,
    sample_count INTEGER,
    flags        INTEGER NOT NULL DEFAULT 0,
    synced_at    INTEGER,
    PRIMARY KEY (device_id, seq)
  );
  CREATE INDEX IF NOT EXISTS idx_cranks_time ON crank_events(device_id, epoch_s DESC);
  CREATE INDEX IF NOT EXISTS idx_cranks_battery ON crank_events(battery_id, epoch_s DESC);

  CREATE TABLE IF NOT EXISTS waveforms (
    device_id TEXT NOT NULL,
    seq       INTEGER NOT NULL,
    points    TEXT NOT NULL,   -- JSON [[tMs,v,a],...]
    PRIMARY KEY (device_id, seq)
  );

  CREATE TABLE IF NOT EXISTS samples (
    device_id TEXT NOT NULL,
    epoch_s   INTEGER NOT NULL,
    volts     REAL NOT NULL,
    amps      REAL NOT NULL,
    temp_c    REAL,
    soc       REAL,
    PRIMARY KEY (device_id, epoch_s)
  );
  CREATE INDEX IF NOT EXISTS idx_samples_time ON samples(device_id, epoch_s DESC);

  -- Hourly rollups. Raw samples are pruned past a retention window; these are
  -- what the long-range charts read, so a year of history stays cheap.
  CREATE TABLE IF NOT EXISTS sample_rollups (
    device_id  TEXT NOT NULL,
    hour_s     INTEGER NOT NULL,
    v_min      REAL, v_max REAL, v_avg REAL,
    a_min      REAL, a_max REAL, a_avg REAL,
    temp_avg   REAL,
    soc_avg    REAL,
    n          INTEGER NOT NULL,
    PRIMARY KEY (device_id, hour_s)
  );

  -- Persisted SoC filter state, so closing the app does not reset the estimate.
  CREATE TABLE IF NOT EXISTS soc_state (
    device_id            TEXT PRIMARY KEY,
    soc                  REAL NOT NULL,
    confidence           REAL NOT NULL,
    rested_seconds       REAL NOT NULL DEFAULT 0,
    seconds_since_anchor REAL NOT NULL DEFAULT 0,
    drift_ah             REAL NOT NULL DEFAULT 0,
    updated_at           INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS alerts (
    id             TEXT PRIMARY KEY,
    vehicle_id     TEXT REFERENCES vehicles(id) ON DELETE CASCADE,
    device_id      TEXT,
    kind           TEXT NOT NULL,
    severity       TEXT NOT NULL,
    title          TEXT NOT NULL,
    body           TEXT,
    created_at     INTEGER NOT NULL,
    acknowledged_at INTEGER,
    snoozed_until  INTEGER,
    notified_at    INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_alerts_open ON alerts(vehicle_id, acknowledged_at, created_at DESC);
  `,

  /* v2 — the waveform's time axis, as reported by the device.
   *
   * The firmware records the leading edge of a crank from a pre-trigger ring
   * and halves its bucket width when the 256-point buffer fills, so the points
   * are no longer one fixed 8 ms step and no longer start at the trigger.
   * Without these, a stored crank cannot say where its own samples sit in time.
   *
   * ⚠️ NULL, NOT 0. Zero is what the wire sends for firmware that predates the
   * field, and decodeWaveform keys on it to fall back to the old estimate. A
   * DEFAULT 0 here would make every row already on a phone claim a 0 ms bucket. */
  `
  ALTER TABLE crank_events ADD COLUMN bucket_ms  INTEGER;
  ALTER TABLE crank_events ADD COLUMN pre_points INTEGER;
  `,

  /* v3 — the contract-v2 measurements.
   *
   * The 44-byte crank record had no room left, so the firmware was measuring
   * v_max, i_max, i_at_vmin and four phase times at 3906 SPS and could not send
   * any of them: the phone knew a dip depth and a duration and nothing about
   * the shape of the event. The record is 64 bytes at contract v2.
   *
   * ⚠️ ALL NULLABLE WITH NO DEFAULT. 0 A of peak charge and 0 ms to the
   * minimum are both real readings, so a DEFAULT 0 would make every crank
   * already on this phone — and every crank from a v1 device — claim
   * measurements that were never taken. */
  `
  ALTER TABLE crank_events ADD COLUMN v_max        REAL;
  ALTER TABLE crank_events ADD COLUMN i_max        REAL;
  ALTER TABLE crank_events ADD COLUMN i_at_vmin    REAL;
  ALTER TABLE crank_events ADD COLUMN t_vmin_ms    INTEGER;
  ALTER TABLE crank_events ADD COLUMN t_ipeak_ms   INTEGER;
  ALTER TABLE crank_events ADD COLUMN t_recover_ms INTEGER;
  ALTER TABLE crank_events ADD COLUMN t_catch_ms   INTEGER;
  `,

  /* v4 — open-circuit voltage history.
   *
   * ⚠️ OCV IS THE ONLY DIRECT READ OF STATE OF CHARGE THIS PRODUCT HAS, AND IT
   * WAS BEING COMPUTED AND THROWN AWAY. socFromOcv() has always existed and
   * stepSoc() uses it to correct the coulomb counter, but nothing kept the
   * readings - so there was no way to answer "is this battery holding charge
   * worse than it did in March", which is a different question from internal
   * resistance and catches a different failure (sulfation and self-discharge,
   * rather than plate degradation).
   *
   * A row is only written after the battery has rested a while, so these are
   * sparse - a handful a week, not a stream. rested_s is stored because the
   * reading's trustworthiness depends on it: 30 minutes of quiet gives a usable
   * number, 4 hours gives a settled one, and a consumer of this table must be
   * able to tell them apart rather than treating every row as equal. */
  `
  CREATE TABLE IF NOT EXISTS ocv_readings (
    device_id  TEXT NOT NULL,
    epoch_s    INTEGER NOT NULL,
    volts      REAL NOT NULL,
    temp_c     REAL,
    -- SoC implied by this reading alone, via the chemistry curve. Stored rather
    -- than recomputed so a later change to the curve cannot silently rewrite
    -- history: what the app told the user at the time is what it keeps.
    soc        REAL,
    rested_s   INTEGER NOT NULL,
    synced_at  INTEGER,
    PRIMARY KEY (device_id, epoch_s)
  );
  CREATE INDEX IF NOT EXISTS idx_ocv_time ON ocv_readings(device_id, epoch_s DESC);
  `,

  /* v5 — a sync watermark per table.
   *
   * ⚠️ syncToCloud RE-UPLOADED EVERYTHING ON EVERY RUN. Every vehicle, every
   * crank, every rollup, every waveform - an upsert is idempotent so it was
   * correct, but the cost is O(all data ever recorded) per sync, and it now
   * runs automatically after each device download rather than when somebody
   * presses a button. A year of logging is half a million rollup rows being
   * re-sent every few minutes over a phone connection.
   *
   * A watermark per (table, device) makes it O(new). It records what was
   * CONFIRMED accepted, so a failed or partial push simply re-sends next time -
   * the safe direction, since an upsert cannot double-count. */
  `
  CREATE TABLE IF NOT EXISTS sync_state (
    scope      TEXT NOT NULL,
    device_id  TEXT NOT NULL DEFAULT '',
    watermark  INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (scope, device_id)
  );
  `,

  /* v6 — archive, because Delete was destroying the evidence.
   *
   * ⚠️ deleteVehicleDeep ISSUED SEVEN `DELETE FROM` STATEMENTS. Removing a
   * vehicle took its waveforms, crank events, samples, rollups, soc_state and
   * OCV readings with it. On a project whose purpose is validating a state of
   * health algorithm against recorded measurements, that was the most
   * expensive button in the app, and it was labelled "Delete".
   *
   * A user action may now HIDE data and never destroy it. The vehicle row
   * stays and gains archived_at; nothing keyed by device_id is touched at all,
   * so the crank history outlives the vehicle, the battery and the pairing -
   * re-pair the same monitor a year later and its record is intact.
   *
   * ⚠️ NOT A COLUMN ON THE MEASUREMENTS. Archiving is a property of the
   * VEHICLE, and putting a flag on every child row would mean seven writes
   * that can each half-fail, plus a filter on every hot read. One column, and
   * the fleet list filters on it. */
  `
  ALTER TABLE vehicles ADD COLUMN archived_at INTEGER;
  CREATE INDEX IF NOT EXISTS idx_vehicles_archived ON vehicles(archived_at);
  `,

  /* v7 - one alert per ongoing condition, and "Got it" that means it.
   *
   * Chris had FORTY-NINE identical "weak start" alerts on one vehicle, arriving
   * every two minutes, and acknowledging them did nothing. Two defects, and the
   * first one caused the second to be invisible.
   *
   * ⚠️ 1. upsertCloudAlert TURNED NULL INTO 0 ON EVERY CLOUD ROUND TRIP.
   * It merged the snooze as MAX(COALESCE(a,0), COALESCE(b,0)), which for two
   * NULLs is 0, not NULL. raiseAlert's dedupe asked
   * `snoozed_until IS NULL OR snoozed_until > now` - false for 0 - so it found
   * no existing alert and inserted another. listAlerts asked
   * `snoozed_until IS NULL OR snoozed_until <= now` - TRUE for 0 - so every one
   * of them was displayed. Invisible to the dedupe, visible to the user, once
   * per sync, for ever.
   *
   * The two predicates were inverses of each other written twice, and 0 fell
   * into the gap. There is now one definition of "live" (alertLiveSql) that
   * both use, and the snooze merge preserves NULL.
   *
   * ⚠️ 2. ACKNOWLEDGING RE-ARMED THE ALERT. The dedupe required
   * `acknowledged_at IS NULL`, so the moment you dismissed a condition that was
   * still true, the next pass raised it again - by design, accidentally. "Got
   * it" has to mean "stop telling me about THIS", and the only honest way to
   * re-arm is when the condition actually clears. resolved_at records that:
   * runAlertPass closes any alert whose kind no longer fires, and a later
   * recurrence is genuinely new.
   *
   * The repair below collapses each (vehicle, kind) run to its OLDEST row -
   * oldest because created_at is when the condition was first seen, which is
   * the fact worth keeping - and inherits an acknowledgement from any of the
   * duplicates, since dismissing one of 49 identical alerts plainly meant all
   * of them. Nothing is deleted: the rest are resolved, so they leave the
   * inbox and stay in the record. */
  `
  ALTER TABLE alerts ADD COLUMN resolved_at INTEGER;

  UPDATE alerts SET snoozed_until = NULL WHERE snoozed_until = 0;

  UPDATE alerts SET acknowledged_at = (
    SELECT MIN(b.acknowledged_at) FROM alerts b
     WHERE b.vehicle_id IS alerts.vehicle_id AND b.kind = alerts.kind
       AND b.acknowledged_at IS NOT NULL)
  WHERE acknowledged_at IS NULL
    AND EXISTS (SELECT 1 FROM alerts b
                 WHERE b.vehicle_id IS alerts.vehicle_id AND b.kind = alerts.kind
                   AND b.acknowledged_at IS NOT NULL);

  UPDATE alerts SET resolved_at = strftime('%s','now')
   WHERE resolved_at IS NULL
     AND id NOT IN (SELECT id FROM alerts a
                     WHERE a.created_at = (SELECT MIN(c.created_at) FROM alerts c
                                            WHERE c.vehicle_id IS a.vehicle_id
                                              AND c.kind = a.kind)
                     GROUP BY a.vehicle_id, a.kind);

  DROP INDEX IF EXISTS idx_alerts_open;
  CREATE INDEX IF NOT EXISTS idx_alerts_open
    ON alerts(vehicle_id, kind, resolved_at, acknowledged_at, created_at DESC);
  `,

  /* v8 - the raw inputs behind every estimate, kept as a time series.
   *
   * Chris: "this raw data should be stored in the phone and on the database
   * just like it is with the mobile phone so we can always download and use
   * this data to alter our algorithms."
   *
   * ⚠️ EVERYTHING STORED UNTIL NOW WAS A CONCLUSION. soc_state holds a state
   * of charge; crank_events holds a resistance. Neither carries the
   * accumulators they came from, so no later version of the maths could be run
   * over recorded history - a change to the temperature curve or the
   * efficiency model applies going forward only, and two methods can never be
   * compared on the same real data.
   *
   * ⚠️ A TIME SERIES, NOT A CURRENT-VALUE ROW. soc_state is one row per device
   * that gets overwritten, which is right for "where is it now" and useless
   * for "what did it learn, and when". One row per read means the gain table
   * can be watched converging, and a reboot shows up as the counter resetting.
   *
   * The primary key is (device_id, read_at) so a re-read at the same second is
   * idempotent rather than a duplicate - the sync can run twice without
   * doubling the series. */
  `
  CREATE TABLE IF NOT EXISTS estimator_state (
    device_id        TEXT NOT NULL,
    read_at          INTEGER NOT NULL,   -- when the PHONE read it
    anchored         INTEGER NOT NULL DEFAULT 0,
    trip_chg_as      REAL,
    trip_dsg_as      REAL,
    -- Eight learned gains. Stored as JSON rather than sixteen columns: they
    -- are read and written as a set, never queried individually, and the band
    -- count is a property of the firmware's model rather than of this schema.
    gains_chg        TEXT,
    gains_dsg        TEXT,
    last_ocv_volts   REAL,
    last_ocv_temp_c  REAL,
    last_ocv_epoch   INTEGER,
    last_ocv_rested_s INTEGER,
    state_saved_at   INTEGER,
    reboots          INTEGER,
    rated_cca        REAL,
    PRIMARY KEY (device_id, read_at)
  );
  CREATE INDEX IF NOT EXISTS idx_estimator_state_device
    ON estimator_state(device_id, read_at DESC);
  `,

  /* v9 - how each OCV was arrived at, and from what.
   *
   * ⚠️ THE METHOD IS PART OF THE MEASUREMENT. The CDR gets an OCV two ways: a
   * fit through three 20-minute averages at 65 minutes, and a direct reading
   * once the battery has rested 12 hours. They are different claims with
   * different errors - the CDR measured the fit at 0.3% against the 12-hour
   * truth - and a column holding just the volts makes them indistinguishable
   * afterwards.
   *
   * ⚠️ AND THE EXTRAPOLATION IS KEPT EVEN AFTER THE TRUTH ARRIVES. When one
   * rest runs past 12 hours the row carries both, which is what turns that
   * 0.3% from a figure on a slide into something measurable on this battery,
   * with this board, at this temperature. */
  `
  ALTER TABLE estimator_state ADD COLUMN ocv_method INTEGER;
  ALTER TABLE estimator_state ADD COLUMN ocv_v0 REAL;
  ALTER TABLE estimator_state ADD COLUMN ocv_v1 REAL;
  ALTER TABLE estimator_state ADD COLUMN ocv_v2 REAL;
  ALTER TABLE estimator_state ADD COLUMN ocv_extrapolated REAL;
  `,

  /* v10 - where the car was, as a timestamped stream.
   *
   * ⚠️ NOT KEYED BY TRIP, AND THAT IS DELIBERATE. A trip is DERIVED from the
   * log after the fact (see src/domain/trips.ts) and recomputed on every read,
   * so it has no durable id to hang points off - and tying them to one would
   * mean a trip whose boundaries shifted by a sample orphaned its own route.
   * Location is its own stream keyed by device and time; a trip's route is
   * whatever falls between its start and end. The two join on the clock, which
   * is the only thing they both trust.
   *
   * ⚠️ AND IT IS RECORDED LIVE WHILE THE TRIP IS NOT. That asymmetry is
   * unavoidable: the board records voltage whether or not anyone is listening,
   * and only the phone has a GPS. So a drive with the phone left at home still
   * becomes a trip - with no route. The page has to say which, rather than
   * showing an empty map.
   *
   * accuracy_m is kept because a point with 400 m of error drawn as a hard
   * line through a neighbourhood is a confident lie; the renderer drops them. */
  `
  CREATE TABLE IF NOT EXISTS location_points (
    device_id   TEXT NOT NULL,
    epoch_s     INTEGER NOT NULL,
    lat         REAL NOT NULL,
    lng         REAL NOT NULL,
    accuracy_m  REAL,
    speed_mps   REAL,
    altitude_m  REAL,
    PRIMARY KEY (device_id, epoch_s)
  );
  CREATE INDEX IF NOT EXISTS idx_location_points_device
    ON location_points(device_id, epoch_s);
  `,

  /* v11 - retiring a monitor without losing what it measured.
   *
   * A board dies and gets swapped. The vehicle, the battery and the baseline
   * are all unchanged; only the instrument moved. Crank events are keyed by
   * device_id because they ARE measurements by a specific instrument, so the
   * replacement starts with none.
   *
   * ⚠️ THE OLD DEVICE KEEPS ITS vehicle_id, and that is the whole point of a
   * flag rather than unpairing. `unpairDevice` sets vehicle_id NULL, which
   * would orphan every crank that board ever took: the vehicle-scoped export
   * walks devices BY vehicle_id (exportBuilder's `wantedIds`), so the old
   * measurements would silently vanish from the archive of the car they were
   * taken on. Retired, not disowned.
   *
   * ⚠️ AND MEASUREMENTS FROM TWO BOARDS ARE NOT INTERCHANGEABLE. On 2026-09-25
   * a divider constant made every pre-0.14.0 reading 2.00 % high, so averaging
   * a new board's cranks together with an old board's would put a 250 mV step
   * into the history and read as a battery that changed. The health figure
   * therefore stays scoped to the live device, and the changeover is shown
   * rather than smoothed over. */
  `
  ALTER TABLE devices ADD COLUMN replaced_at INTEGER;
  CREATE INDEX IF NOT EXISTS idx_devices_vehicle_live
    ON devices(vehicle_id, replaced_at);
  `,

  /* v12 - when the link was up, so a drive can say where it stopped watching.
   *
   * ⚠️ A GAP IN THE DATA HAS TWO CAUSES AND THEY MEAN OPPOSITE THINGS. Nothing
   * recorded between 09:48 and 10:48 is either "the car sat still for an hour"
   * or "the phone lost the monitor and we have no idea what happened" - and on
   * 2026-09-27 the app drew the first when the truth was the second, because
   * the only evidence it kept was the absence of rows. A trip page that cannot
   * tell those apart will confidently draw a drive that ends where the radio
   * dropped, which is a wrong number that looks right.
   *
   * ⚠️ IT IS THE PHONE'S VIEW, NOT THE BOARD'S. The device keeps logging
   * whether or not anyone is connected; these rows say when WE could hear it.
   * That is exactly the distinction needed to decide whether a hole in the log
   * is real or just unobserved, so it must never be inferred from the samples
   * it exists to explain.
   *
   * `reason` is free text for the radio's own words and is for humans reading
   * a trip, never for logic - a CoreBluetooth message is not a stable enum. */
  `
  CREATE TABLE IF NOT EXISTS link_events (
    device_id TEXT    NOT NULL,
    epoch_s   INTEGER NOT NULL,
    event     TEXT    NOT NULL,
    reason    TEXT,
    PRIMARY KEY (device_id, epoch_s, event)
  );
  CREATE INDEX IF NOT EXISTS idx_link_events_device
    ON link_events(device_id, epoch_s);
  `,

  /* v13 - what the car draws while it is switched off.
   *
   * ⚠️ THESE COME OFF THE BOARD AND CANNOT BE DERIVED FROM `samples`. That
   * series quantises current at 0.1 A, so the entire interesting range - a
   * healthy 25 mA, a suspicious 100 mA, a bad 300 mA - lives inside the first
   * three counts, and every resting sample recorded on 2026-09-27 read exactly
   * 0.00 A. The board integrates in double at loop rate; this is the only
   * place the number exists.
   *
   * ⚠️ TWO PAIRS, NOT ONE, AND THE SECOND PAIR IS THE DIAGNOSIS. park_as is
   * everything taken out since the engine stopped, which is what state of
   * charge needs. park_rest_as counts only genuinely quiescent passes, which
   * is where a parasitic fault shows up - so somebody sitting with the radio
   * on does not read as a fault, and a real fault is not buried inside a large
   * legitimate draw. Collapsing them into one column loses the distinction the
   * feature exists to make. */
  `
  ALTER TABLE estimator_state ADD COLUMN park_as REAL;
  ALTER TABLE estimator_state ADD COLUMN park_seconds INTEGER;
  ALTER TABLE estimator_state ADD COLUMN park_rest_as REAL;
  ALTER TABLE estimator_state ADD COLUMN park_rest_seconds INTEGER;
  ALTER TABLE estimator_state ADD COLUMN park_open INTEGER;
  -- ⚠️ AND THE CALIBRATION FLAG, CACHED ON THE DEVICE ROW. Config.zeroed is
  -- read live over BLE and was stored nowhere, so it existed only on the
  -- diagnostics screen while connected. The parked-draw assessment needs it,
  -- and the whole point of that assessment is reading it while you are AWAY
  -- from the car - so without this the one screen that must know whether the
  -- number can be trusted is the one screen that cannot ask.
  ALTER TABLE devices ADD COLUMN zeroed INTEGER;
  `,

  /* v14 - whether the stored charge estimate was ever anchored to a rest.
   *
   * ⚠️ loadSocState HAS ALWAYS READ THIS COLUMN AND IT HAS NEVER EXISTED. The
   * read falls back to `confidence > 0.25`, which was the honest discriminator
   * while there was nothing better - but stepSoc decays confidence toward a
   * floor of 0.1 as a car sits, so a GENUINELY ANCHORED estimate that has not
   * seen a rest for a day comes back from the database unanchored. socQuality
   * then renders "not measured" and the charge percentage disappears from the
   * home card after an app restart, on a measurement the board really did make.
   *
   * ⚠️ NULL, NOT DEFAULT 0. An existing row predates the column and we cannot
   * know which it was, so the fallback above still decides for those - and only
   * for those. Defaulting them to 0 would erase a real anchor; defaulting to 1
   * would restore the old hardcoded 0.5/0.2 seed as though it were measured.
   */
  `
  ALTER TABLE soc_state ADD COLUMN anchored INTEGER;
  `,

  /* v15 - what the board itself was doing at each sync.
   *
   * ⚠️ THE BOARD HAS BEEN TELLING US AND NOBODY WROTE IT DOWN. Status already
   * carries millis() at byte 30 and esp_get_free_heap_size() at byte 34,
   * refreshed on EVERY telemetry push, and decodeStatus has always returned
   * both - but the only reader was the diagnostics screen, which shows them
   * while you stand there and stores nothing. So when Luke's board disconnects
   * mid-transfer we cannot tell a REBOOT from a DROPPED LINK, which are
   * different faults with different fixes, and every hypothesis stays
   * unfalsifiable.
   *
   * ⚠️ clock_uptime_ms EXISTED AND WAS WRITTEN AS THE LITERAL 0 (store.ts).
   * Its own comment says it is there so past cranks can be dated after the
   * fact, and resolveEpoch() does exactly that - against a zero that makes
   * every resolution wrong by the board's entire uptime.
   *
   * Uptime going BACKWARDS between two syncs is a reboot, and that is the
   * whole question. Free heap trending down across one transfer is the other
   * candidate. Both are already on the wire; this only stores them.
   */
  `
  ALTER TABLE devices ADD COLUMN free_heap INTEGER;
  ALTER TABLE devices ADD COLUMN last_error_code INTEGER;
  `,

  /* v16 - what firmware 0.28 reports about itself, and what the app now keeps
   * about its own readings. Every column is nullable with no default: a row
   * written before this entry, or from a 0.22-0.27 board, has nothing to say
   * and must read as "not reported", never as 0.
   *
   * ⚠️ link_events.reset_reason / uptime_ms. Luke's "it keeps disconnecting"
   * could not be told apart from "it keeps REBOOTING", because the only
   * evidence kept was the absence of rows. The 'up' row now carries the
   * esp_reset_reason() the board reports (STATUS byte 28, firmware >= 0.26;
   * 0 = not reported) and its millis() at reconnect, so an uptime under two
   * minutes IS a boot, and the reason says what kind.
   *
   * ⚠️ estimator_state.capacity_ah / park_rest_net / flags / min_free_heap.
   * The coulomb counter is scaled to the commissioned Ah on 0.28 (fallback
   * CCA/10); capacity_ah is the Ah the board was actually using, so a stored
   * SoC can be re-derived. park_rest_net records whether the parked-draw
   * accumulator was a signed net integral (0.28) or the rectified one before
   * it, which inflates by ~30 mA of noise - the two are not comparable and a
   * column that said only "amps" would average them. flags is RawState byte 2
   * (bit0 ESTIMATORS_RAN, bit1 PARK_REST_IS_NET), LOCAL ONLY. min_free_heap is
   * esp_get_minimum_free_heap_size(), the number that answers whether the
   * Bluedroid heap is what drops the link.
   *
   * ⚠️ ocv_readings.soc_method. The OCV -> SoC curve changed on 2026-10-01
   * from a hand-copied line to the fact-checked BCI table. A stored soc is
   * what the app told the user at the time and is never recomputed, so it has
   * to say which curve produced it or every old row is ambiguous. LOCAL ONLY;
   * the cloud keeps soc as the method at write time (sync.ts says so).
   *
   * ⚠️ devices.last_raw_state_error. A RawState frame the app could not decode
   * used to be swallowed as "characteristic absent". It is the opposite fault:
   * the board is newer than the app. LOCAL ONLY, for the diagnostics screen.
   *
   * ⚠️ device_calibration IS A TIME SERIES, NOT A CURRENT-VALUE ROW. The
   * Config frame carries the calibration registers the board holds in NVS -
   * when it was zeroed, at what temperature, the shunt and trims - and on
   * 0.28 the ADC's frame-integrity counters (reinits, CRC failures, the zero
   * in counts). They are re-read on every connect, and a sample or a crank
   * can then be traced to the calibration state it was taken under, which is
   * the provenance a defensible measurement needs. Local only: the current
   * state reaches the cloud as devices.zeroed. */
  `
  ALTER TABLE link_events ADD COLUMN reset_reason INTEGER;
  ALTER TABLE link_events ADD COLUMN uptime_ms INTEGER;
  ALTER TABLE estimator_state ADD COLUMN capacity_ah INTEGER;
  ALTER TABLE estimator_state ADD COLUMN park_rest_net INTEGER;
  ALTER TABLE estimator_state ADD COLUMN flags INTEGER;
  ALTER TABLE estimator_state ADD COLUMN min_free_heap INTEGER;
  ALTER TABLE ocv_readings ADD COLUMN soc_method TEXT;
  ALTER TABLE devices ADD COLUMN last_raw_state_error TEXT;
  CREATE TABLE IF NOT EXISTS device_calibration (
    device_id        TEXT NOT NULL,
    read_at          INTEGER NOT NULL,   -- when the PHONE read the Config frame
    calibrated_at    INTEGER,            -- epoch of the last bench calibration; 0 = never
    volts_calibrated INTEGER,
    zeroed           INTEGER,
    zero_temp_c      REAL,
    shunt_micro_ohm  INTEGER,
    v_gain_ppm       INTEGER,
    v_offset_uv      INTEGER,
    -- 0.28+ only (Config byte 30 bit7 FIELDS_PRESENT); NULL from older boards.
    zero_counts      INTEGER,
    crc_proven       INTEGER,
    crc_enforced     INTEGER,
    crc_bad          INTEGER,
    reinits          INTEGER,
    PRIMARY KEY (device_id, read_at)
  );
  `,

  /* v17 - housekeeping that has to be a migration, because the statements
   * that need undoing have already run on every phone.
   *
   * ⚠️ FIVE INDEXES DUPLICATED THEIR TABLE'S PRIMARY KEY. idx_samples_time
   * (v1), idx_ocv_time (v4), idx_estimator_state_device (v8),
   * idx_location_points_device (v10) and idx_link_events_device (v12) are each
   * equal to - or for link_events a strict prefix of - the PRIMARY KEY, so
   * SQLite kept a second identical b-tree and paid for it on every insert:
   * 25-35 % extra on a 12k-sample bulk insert, measured. A composite PK's
   * autoindex is walked in either direction, so the DESC orderings they were
   * created for cost nothing without them; __tests__/duplicateIndexes.test.ts
   * pins the query plans as SEARCHes on the PK. The CREATE statements stay in
   * their historical entries - they ran once and will not run again.
   *
   * ⚠️ AND THE GHOST DEVICES. commission.tsx took the device id from the
   * scan's advertised-name FRAGMENT ("96AE") when nothing better was to hand,
   * and upsertDevice wrote a row for it. Real ids are MAC-derived, twelve
   * lowercase hex characters, read from DEVICE_INFO (sim ids have the same
   * shape). The fragment rows own nothing - every measurement is keyed by the
   * real id - but they sit in the fleet, in exports and in the auto-connect
   * queue as a guaranteed 12 s miss. A row is deleted ONLY when no table holds
   * anything under its id, so a short id that somehow did acquire data is kept
   * for a human to look at rather than orphaning what it owns.
   *
   * ⚠️ `IS NOT NULL` ON EVERY SUBQUERY. alerts.device_id is nullable, and one
   * NULL inside a NOT IN (...) list makes the whole predicate NULL - the purge
   * would then delete nothing while looking like it ran. The other tables
   * declare device_id NOT NULL today; the guard is there so a future ALTER
   * cannot quietly switch the purge off. */
  `
  DROP INDEX IF EXISTS idx_samples_time;
  DROP INDEX IF EXISTS idx_ocv_time;
  DROP INDEX IF EXISTS idx_estimator_state_device;
  DROP INDEX IF EXISTS idx_location_points_device;
  DROP INDEX IF EXISTS idx_link_events_device;

  DELETE FROM devices WHERE length(device_id) <> 12 AND device_id NOT IN (
    SELECT device_id FROM crank_events     WHERE device_id IS NOT NULL UNION
    SELECT device_id FROM samples          WHERE device_id IS NOT NULL UNION
    SELECT device_id FROM waveforms        WHERE device_id IS NOT NULL UNION
    SELECT device_id FROM ocv_readings     WHERE device_id IS NOT NULL UNION
    SELECT device_id FROM estimator_state  WHERE device_id IS NOT NULL UNION
    SELECT device_id FROM link_events      WHERE device_id IS NOT NULL UNION
    SELECT device_id FROM location_points  WHERE device_id IS NOT NULL UNION
    SELECT device_id FROM sample_rollups   WHERE device_id IS NOT NULL UNION
    SELECT device_id FROM alerts           WHERE device_id IS NOT NULL UNION
    SELECT device_id FROM soc_state        WHERE device_id IS NOT NULL);
  `,

  /* v18 - why the board reset, in the board's own words (firmware 0.29.0,
   * DeviceInfo bytes 16-29; src/domain/crashReport.ts has the names).
   *
   * ⚠️ reset_reason SAYS TASK_WDT AND CANNOT SAY WHICH TASK. The 10 s watchdog
   * watches loopTask, the sampler and IDLE0; Chris's board resets ~11 s after
   * every sync starts and the 'up' rows could not tell those three apart. The
   * firmware now reports who starved and where each task was, and DeviceInfo
   * is read on every connect - right after every reset - so the 'up' row is
   * where it belongs, beside the reset reason it explains.
   *
   * Every column NULL for firmware before 0.29 (the report's PRESENT bit is
   * clear), and the phase/bulk columns also NULL when CRUMBS_VALID is clear: a
   * power-on's zeros are not "Idle". ds_* are the wire's deciseconds, as sent. */
  `
  ALTER TABLE link_events ADD COLUMN crash_flags INTEGER;
  ALTER TABLE link_events ADD COLUMN loop_phase INTEGER;
  ALTER TABLE link_events ADD COLUMN ble_phase INTEGER;
  ALTER TABLE link_events ADD COLUMN sampler_phase INTEGER;
  ALTER TABLE link_events ADD COLUMN bulk_op INTEGER;
  ALTER TABLE link_events ADD COLUMN exc_pc INTEGER;
  ALTER TABLE link_events ADD COLUMN ds_since_connect INTEGER;
  ALTER TABLE link_events ADD COLUMN ds_since_bulk INTEGER;
  `,

  /* v19 - the app's own failures, which it recorded nowhere (JS build 40).
   *
   * ⚠️ BEFORE THIS, EVERY APP-SIDE FAILURE LIVED IN MEMORY OR NOWHERE.
   * autoSyncError and cloudError were zustand state, an OTA failure was the
   * firmware screen's component state, a telemetry frame that would not
   * decode was dropped in a bare catch, and no JS exception was caught at
   * all - so "it stopped syncing yesterday" could not be answered after the
   * app restarted. Settings -> Problems & events reads this table beside
   * link_events (src/domain/problems.ts).
   *
   * category: board | connection | sync | cloud | firmware | app.
   * severity: error | warning | info. code is a stable machine code
   * (e.g. 'sync.failed'); message is for a person; detail is free text.
   * js_build and firmware are stamped at write time, because "which build
   * was running" is the first question about any failure. Bounded by
   * pruneAppEvents (90 days / 5,000 rows); pushed to public.app_events. */
  `
  CREATE TABLE IF NOT EXISTS app_events (
    id        TEXT    PRIMARY KEY,
    epoch_ms  INTEGER NOT NULL,
    category  TEXT    NOT NULL,
    severity  TEXT    NOT NULL,
    code      TEXT    NOT NULL,
    message   TEXT    NOT NULL,
    detail    TEXT,
    device_id TEXT,
    js_build  INTEGER,
    firmware  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_app_events_time ON app_events(epoch_ms);
  `,

  /* v20 - the board's storage health (firmware 0.30.0, RawState bytes 75,
   * 93-95, 121 under RawFlag.STORE_HEALTH). On 2026-10-01 a board panicked
   * after every crank because its flash had filled, and nothing it sent could
   * have said so. NULL = the board did not report it, never 0. Pushed to the
   * same columns of public.estimator_state (20261002020000). */
  `
  ALTER TABLE estimator_state ADD COLUMN fs_free_blocks INTEGER;
  ALTER TABLE estimator_state ADD COLUMN fs_free_min_blocks INTEGER;
  ALTER TABLE estimator_state ADD COLUMN waves_stored INTEGER;
  ALTER TABLE estimator_state ADD COLUMN last_save_result INTEGER;
  ALTER TABLE estimator_state ADD COLUMN saves_refused INTEGER;
  `,

  /* v21 - remove four rows that were never measured. On 2026-10-02 a
   * simulator used to check build 41 still held a cloud session, and the rows
   * seeded into it to exercise Problems & events were uploaded to the mirror:
   * a storage event for a firmware no board then ran, a copy of Lukesmobile's
   * real PANIC report, and two reboot-counter readings (424, 437) that made
   * "restarted N times while no phone was connected" count restarts that never
   * happened. They were deleted from the mirror the same day; build 41's pull
   * had already copied them to phones, and pulls never delete. Matched on
   * every identifying column, so no real row can match. */
  `
  DELETE FROM app_events WHERE id = 'seed-st-1' AND code = 'board.save_refused';
  DELETE FROM link_events WHERE device_id = '441d644f733a' AND epoch_s = 1790903328
    AND event = 'up' AND reason IS NULL AND uptime_ms = 383291;
  DELETE FROM estimator_state WHERE device_id = '441d644f733a' AND read_at IN (1790899728, 1790904528)
    AND min_free_heap IS NULL AND trip_chg_as IS NULL AND gains_chg IS NULL AND last_ocv_volts IS NULL;
  `,

  /* v22 - the accuracy batch (plan 2026-10-20 section 4.4, package B1.3).
   * Additive only: two new tables and nullable columns, nothing backfilled,
   * no stored value rewritten. The cloud side is
   * supabase/migrations/20261021000000_accuracy_batch.sql.
   *
   * ⚠️ data_annotations: "these rows are not good for that purpose", one store
   * for every algorithm (src/domain/dataQuality.ts). Seven fault classes and
   * the 10-18 ground test were stored nowhere, so every analysis re-derived
   * its own exclusions and no two backtests dropped the same rows. The id is
   * `${device_id}:${kind}:${from_s}`, so a detector that runs twice writes one
   * row. ROWS ARE RETRACTED (retracted_at), NEVER DELETED: the record of what
   * was believed, and when, is part of the evidence. from_s / to_s are board
   * epochs, like the samples they annotate; to_s NULL = still open. source is
   * 'detector' | 'owner' | 'analysis', enforced in src/db (upsertAnnotation)
   * and by a CHECK in the cloud - not here, because a CHECK on an enum would
   * make resetAll.test.ts's generic one-row seed unwritable.
   *
   * ⚠️ temp_references: a battery-case temperature taken by hand (B4.3),
   * against which the board's own temperature can be lagged (B3.5).
   * updated_at is its last-write-wins stamp between phones (a correction made
   * on one phone must not be undone by another phone's stale copy); pushed_at
   * (local only) is the updated_at the cloud is known to hold, so a row is
   * sent only when this phone changed it - a pulled row is never sent back.
   *
   * Columns, every one NULL = "not reported / not known", never 0 or false:
   *  - crank_events.capture_rev / capture_rev_source ('record' when the crank
   *    flags carried it, 'timeline' when inferred from the firmware history);
   *  - ocv_readings.firmware, estimator_state.firmware: the firmware the phone
   *    had recorded for the board when the row was written;
   *  - estimator_state.anchor_byte: RawState byte 1 as decoded (0.34.0+ packs
   *    the anchor kind and age there; older boards write 0 or 1);
   *  - device_calibration.itc_counts_per_c / shunt_verified / zero_forced /
   *    self_current_set: Config bytes 36-37 and byte 28 bits 3-5 (0.34.0+);
   *  - batteries.rated_cca_source ('label' | 'user' | 'catalog-midpoint' |
   *    'barcode-title') and rating_standard ('SAE' | 'EN' | 'DIN' | 'JIS');
   *  - soc_state.anchor_*: the rested anchor the phone's counter was seeded
   *    from (B3.2). LOCAL ONLY, like the rest of soc_state. */
  `
  CREATE TABLE IF NOT EXISTS data_annotations (
    id               TEXT PRIMARY KEY,
    device_id        TEXT NOT NULL,
    kind             TEXT NOT NULL,
    from_s           INTEGER NOT NULL,
    to_s             INTEGER,
    source           TEXT NOT NULL,
    detector         TEXT,
    detector_version INTEGER,
    params           TEXT,
    note             TEXT,
    retracted_at     INTEGER,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    CHECK (to_s IS NULL OR to_s >= from_s)
  );
  CREATE INDEX IF NOT EXISTS idx_data_annotations_device ON data_annotations(device_id, from_s);

  CREATE TABLE IF NOT EXISTS temp_references (
    device_id TEXT    NOT NULL,
    epoch_s   INTEGER NOT NULL,
    case_c    REAL    NOT NULL,
    method    TEXT,
    note      TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0,
    pushed_at  INTEGER,
    PRIMARY KEY (device_id, epoch_s)
  );

  ALTER TABLE crank_events ADD COLUMN capture_rev INTEGER;
  ALTER TABLE crank_events ADD COLUMN capture_rev_source TEXT;
  ALTER TABLE ocv_readings ADD COLUMN firmware TEXT;
  ALTER TABLE estimator_state ADD COLUMN anchor_byte INTEGER;
  ALTER TABLE estimator_state ADD COLUMN firmware TEXT;
  ALTER TABLE device_calibration ADD COLUMN itc_counts_per_c REAL;
  ALTER TABLE device_calibration ADD COLUMN shunt_verified INTEGER;
  ALTER TABLE device_calibration ADD COLUMN zero_forced INTEGER;
  ALTER TABLE device_calibration ADD COLUMN self_current_set INTEGER;
  ALTER TABLE batteries ADD COLUMN rated_cca_source TEXT;
  ALTER TABLE batteries ADD COLUMN rating_standard TEXT;
  ALTER TABLE soc_state ADD COLUMN anchor_kind TEXT;
  ALTER TABLE soc_state ADD COLUMN anchor_epoch_s INTEGER;
  ALTER TABLE soc_state ADD COLUMN anchor_parked_s INTEGER;
  ALTER TABLE soc_state ADD COLUMN anchor_temp_c REAL;
  ALTER TABLE soc_state ADD COLUMN anchor_temp_valid INTEGER;
  ALTER TABLE soc_state ADD COLUMN anchor_volts_cal INTEGER;
  `,

  /* v23 - the last fleet the phone computed, so a launch can show it at once
   * (F1 fast-start, OPEN_WORK E5 item 2). One row: the fleet summaries the home
   * and vehicle screens render from, as src/state/fleetCache.ts encodes them,
   * with when they were computed, the JS_BUILD that computed them and the
   * summary format. LOCAL ONLY and DERIVED: never synced, never a measurement,
   * rebuilt by every successful refreshFleet; a different build or format, a
   * vehicle, battery or device that no longer matches, or a row that does not
   * decode is ignored (the launch then waits for the refresh, as before). */
  `
  CREATE TABLE IF NOT EXISTS fleet_cache (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    format         INTEGER NOT NULL,
    js_build       INTEGER NOT NULL,
    computed_at_ms INTEGER NOT NULL,
    body           TEXT NOT NULL
  );
  `,

  /* v24 - one car recorded as several vehicles (OPEN_WORK E16). merged_into names the vehicle this one's records now
   * show under. The cloud's to set: no phone writes it and the push does not send it, so it cannot be rolled back
   * by a stale copy. Rows are not moved; clearing it undoes the merge. */
  `
  ALTER TABLE vehicles ADD COLUMN merged_into TEXT;
  `,

  /* v25 - what firmware 0.47.0's Status bytes 4-23 report (OPEN_WORK E45 F2). The board's `cal temp` trim
   * (degC ADDED to every temperature it reports; board 1c8f5733cfae carries about -7 C since 2026-11-08 and nothing
   * showed it), and the heap's largest free block and low-water mark beside free_heap, so fragmentation and the
   * in-boot decline can be read from the data. On devices the latest read; on device_calibration the trim each
   * calibration snapshot was taken under. NULL = not reported (firmware before 0.47.0), never 0. */
  `
  ALTER TABLE devices ADD COLUMN temp_trim_c REAL;
  ALTER TABLE devices ADD COLUMN largest_free_block INTEGER;
  ALTER TABLE devices ADD COLUMN min_free_heap INTEGER;
  ALTER TABLE device_calibration ADD COLUMN temp_trim_c REAL;
  `,

  /* v26 - a route held until the car's engine says it is the car's (OPEN_WORK E45).
   * A session that began at a car's geofence and has not heard that board's
   * engine writes its fixes HERE, not into location_points: 10 such sessions
   * put 4,928 fixes of another car under the Silverback Corolla's board, and
   * every phone and the export showed them (E44). route_holds is one row per
   * session: pending until the board's engine is heard (live) or its own log
   * shows the engine running across the window ('car': the fixes are copied
   * into location_points and pushed), or the log covers the window with the
   * car at rest ('not-car': kept here, never shown, never uploaded - and
   * judged again whenever that evidence changes). Nothing live ever decides
   * 'not-car'. LOCAL
   * ONLY: never synced. Nothing here is deleted by a verdict; the rows are the
   * record of what was judged and why (src/lib/routeHolds.ts). */
  `
  CREATE TABLE IF NOT EXISTS route_holds (
    id          TEXT PRIMARY KEY,
    device_id   TEXT NOT NULL,
    from_s      INTEGER NOT NULL,
    to_s        INTEGER NOT NULL,
    verdict     TEXT NOT NULL DEFAULT 'pending',   -- 'pending' | 'car' | 'not-car' (db/index.ts RouteHoldVerdict)
    reason      TEXT,
    created_at  INTEGER NOT NULL,
    closed_at   INTEGER,
    decided_at  INTEGER,
    -- the board's evidence a 'not-car' verdict was made on (rows + clock annotations over the window):
    -- when it changes, the hold is judged again (lib/routeHolds.ts). NULL until judged from the log.
    evidence_key TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_route_holds_device ON route_holds(device_id, verdict);
  CREATE TABLE IF NOT EXISTS route_held_fixes (
    hold_id     TEXT NOT NULL,
    device_id   TEXT NOT NULL,
    epoch_s     INTEGER NOT NULL,
    lat         REAL NOT NULL,
    lng         REAL NOT NULL,
    accuracy_m  REAL,
    speed_mps   REAL,
    altitude_m  REAL,
    PRIMARY KEY (hold_id, epoch_s)
  );
  `,

  /* v27 - what a held route's own session knew about the board (OPEN_WORK E48).
   * A board's engine running across a held window is not this phone in that
   * car: on 2026-12-02 another phone drove the Corolla while Chris's held route
   * was another car's, and the window rule released it. The session's count of
   * driving fixes, and of those made with the board's BLE link up, is the one
   * piece of evidence only this phone has (link_events do not say which phone),
   * so it is kept with the hold when the session closes it. NULL on a hold
   * closed before this build. LOCAL ONLY, like the table. */
  `
  ALTER TABLE route_holds ADD COLUMN driving_fixes INTEGER;
  ALTER TABLE route_holds ADD COLUMN linked_driving_fixes INTEGER;
  `,
];
