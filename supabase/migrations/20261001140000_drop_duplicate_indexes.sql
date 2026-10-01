-- Six indexes that duplicate the primary key they sit beside.
--
-- Each one is the leading columns of its table's primary key, in the same order,
-- with the last column DESC. A b-tree is scanned in either direction, so
-- "newest first for this owner and device" is served by the primary key alone;
-- the extra index adds a second copy of every key to every insert, and these are
-- the tables the phone writes most (samples, estimator_state, link_events,
-- location_points). Measured on the live project 2026-10-01 (pg_indexes):
--
--   idx_samples_owner_time      (owner_id, device_id, epoch_s DESC)  = samples_pkey
--   idx_ocv_owner_time          (owner_id, device_id, epoch_s DESC)  = ocv_readings_pkey
--   idx_estimator_state_device  (owner_id, device_id, read_at DESC)  = estimator_state_pkey
--   idx_location_points_device  (owner_id, device_id, epoch_s DESC)  = location_points_pkey
--   idx_waveforms_owner         (owner_id, device_id, seq DESC)      = waveforms_pkey
--   idx_link_events_device      (owner_id, device_id, epoch_s DESC)  prefix of
--                               link_events_pkey (owner_id, device_id, epoch_s, event)
--
-- The app's reads of these tables (src/lib/sync.ts) filter on owner_id (RLS)
-- and device_id and order or range on the third column, which is exactly the
-- primary key's order. The one exception, the estimator_state pull ordered by
-- read_at across all of an owner's devices, was never served by the dropped
-- index either: it had the same columns in the same order as the key.
-- privilegeHygiene.test.ts recomputes the prefix relation from the earlier
-- migrations rather than trusting this table.
--
-- ⚠️ NOT CONCURRENTLY: a migration runs in a transaction, which DROP INDEX
-- CONCURRENTLY refuses. These tables are small (the largest, samples, held about
-- twelve thousand rows) so the brief ACCESS EXCLUSIVE lock is not a concern.
--
-- The phone drops its own local equivalents in the same release (schema.ts).

drop index if exists public.idx_samples_owner_time;
drop index if exists public.idx_ocv_owner_time;
drop index if exists public.idx_estimator_state_device;
drop index if exists public.idx_location_points_device;
drop index if exists public.idx_link_events_device;
drop index if exists public.idx_waveforms_owner;
