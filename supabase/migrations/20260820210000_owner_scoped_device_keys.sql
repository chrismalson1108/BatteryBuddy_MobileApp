-- A device id is not a global identity, so it cannot be a global key.
--
-- devices.device_id was a bare primary key, and crank_events / sample_rollups
-- keyed on (device_id, seq) and (device_id, hour_s). Those keys are global,
-- but a device id is only unique WITHIN AN OWNER — and the simulated demo
-- fleet ships three constant ids compiled into the app binary
-- (aabbcc010203 / aabbcc040506 / aabbcc070809), identical on every install.
--
-- The consequence was not subtle. The second person to load the demo fleet and
-- press "Sync now" tried to upsert rows another user already owned. RLS will
-- not let them touch those rows, so the upsert raised, and the app surfaced a
-- raw Postgres error with no recovery path — device ids cannot be changed from
-- the UI. The same thing happened to ONE person across a reinstall, because a
-- reinstall mints a new anonymous identity while the old rows keep the ids.
-- With four testers about to install the same build, this was going to happen.
--
-- All three tables are already scoped to owner_id by their RLS policies, so
-- this makes the key say what the policies were enforcing all along.
--
-- Widening a primary key is strictly more permissive than the key it replaces,
-- so no existing row can violate the new constraint.

alter table public.devices        drop constraint if exists devices_pkey;
alter table public.devices        add  primary key (owner_id, device_id);

alter table public.crank_events   drop constraint if exists crank_events_pkey;
alter table public.crank_events   add  primary key (owner_id, device_id, seq);

alter table public.sample_rollups drop constraint if exists sample_rollups_pkey;
alter table public.sample_rollups add  primary key (owner_id, device_id, hour_s);

-- The idempotency the old comment claimed for (device_id, seq) still holds, and
-- now holds per owner: re-syncing the same crank events cannot double-count
-- them, and two people syncing the same demo fleet no longer collide.
comment on table public.crank_events is
  'One row per crank. (owner_id, device_id, seq) is the device''s own identity for the event within its owner, which is what makes the upsert idempotent.';
