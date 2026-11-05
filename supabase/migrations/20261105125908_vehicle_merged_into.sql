-- One car recorded as several vehicles (OPEN_WORK E16).
--
-- !! THE MERGE IS DATA AND MOVES NO ROW. merged_into names the vehicle this one's records now show under. Cranks keep
-- their board and battery, batteries keep their vehicle, devices keep their pairing. A board's readings stay that
-- board's: two boards are two rulers, so the health figure stays on the live board (20260925130000).
--
-- !! NO PHONE WRITES THIS. The vehicle push names its columns and this is not one of them, so an upsert leaves it
-- alone and a stale copy cannot roll it back. Moving batteries.vehicle_id or devices.vehicle_id instead does not
-- hold: phones keep their own copy and it wins. Clearing this undoes the merge.

alter table public.vehicles
  add column if not exists merged_into uuid references public.vehicles(id) on delete set null;

alter table public.vehicles drop constraint if exists vehicles_not_merged_into_self;
alter table public.vehicles add constraint vehicles_not_merged_into_self check (merged_into is null or merged_into <> id);

comment on column public.vehicles.merged_into is
  'The vehicle this one''s records now show under. Set by hand when one car was recorded as several vehicles; null undoes it. No row is moved and no client writes it.';
