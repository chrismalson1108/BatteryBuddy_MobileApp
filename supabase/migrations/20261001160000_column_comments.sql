-- Columns that exist in the schema but that nothing writes - said on the column.
--
-- ⚠️ AN EMPTY COLUMN READS AS "NEVER HAPPENED", NOT AS "NOT BUILT". The init
-- schema was designed ahead of the app (docs/ARCHITECTURE.md is the design, not
-- the as-built record), so some columns describe features that were planned and
-- never shipped. An analyst who finds alerts.notified_at NULL on all 84 alerts
-- would reasonably conclude no alert was ever delivered, when the truth is that
-- no delivery path exists. The comment travels with the column, which is where
-- a reader will look.
--
-- Counts are from read-only SELECTs on the live project, 2026-10-01. Comments
-- only: no column is dropped (they may yet be built), nothing else changes.

-- alerts
comment on column public.alerts.notified_at is
  'Reserved: when a push notification for this alert was delivered. No notification path is built (no server notifier, no Expo push), so this is NULL on every row; NULL does not mean an alert went undelivered.';
comment on column public.alerts.snoozed_until is
  'Epoch seconds until which the owner snoozed this alert from the Alerts tab (3 or 30 days). Written by the phone and mirrored; NULL = not snoozed. 0 rows snoozed as of 2026-10-01.';

-- vehicles
comment on column public.vehicles.vin is
  'Reserved: no screen collects a VIN. Round-tripped by sync, always NULL as built.';
comment on column public.vehicles.plate is
  'Reserved: no screen collects a licence plate. Round-tripped by sync, always NULL as built.';
comment on column public.vehicles.color is
  'Reserved: no screen collects a colour. Round-tripped by sync, always NULL as built.';

-- batteries
comment on column public.batteries.part_number is
  'Reserved: the label scanner can read a part number but commissioning does not store it. Always NULL as built.';
comment on column public.batteries.date_code is
  'Reserved: a scanned date code is used to suggest installed_at and is not stored itself. Always NULL as built.';
comment on column public.batteries.manufactured_at is
  'Reserved: not written by the app. Always NULL as built; installed_at is the date the app records.';
comment on column public.batteries.notes is
  'Reserved: no screen collects notes. Always NULL as built.';

-- state of charge in the slow log
comment on column public.samples.soc is
  'Not reported by real hardware: the board slow log (LogSample) carries volts, amps and temperature only, so this is NULL for every real device. The only non-NULL rows (169 as of 2026-10-01) belong to the simulator device, transport sim. Use the _real views or join devices on transport <> sim.';
comment on column public.sample_rollups.soc_avg is
  'Hourly mean of samples.soc, so NULL for every real device (see samples.soc). Not a state-of-charge history; the raw inputs to one are in estimator_state.';
