-- The phone's route during a drive.
--
-- !! THIS IS THE MOST PERSONAL DATA THE PROJECT HOLDS. Everything else is about
-- a battery; this is where a person was, second by second. It is owner-scoped
-- with no shared-read path at all, it is never joined to anything public, and
-- the app records it only while the engine is running and the monitor is
-- connected - never at launch, never in the background for its own sake.
--
-- !! KEYED BY (device_id, epoch_s), NOT BY TRIP. A trip is DERIVED from the
-- current log (see src/domain/trips.ts) and its boundaries move when the log is
-- re-synced or the thresholds are retuned. A fix stamped with a trip id would
-- be orphaned by any of that; stamped with a time, it re-joins whatever trip
-- covers that second.

create table if not exists public.location_points (
  owner_id   uuid   not null references auth.users(id) on delete cascade,
  device_id  text   not null,
  epoch_s    bigint not null,
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  accuracy_m double precision,
  speed_mps  double precision,
  altitude_m double precision,
  primary key (owner_id, device_id, epoch_s)
);

comment on table public.location_points is
  'Phone GPS fixes recorded while a vehicle was being driven, so a drive can be drawn on a map and coloured by what the battery was doing. Owner-scoped only.';

alter table public.location_points enable row level security;

drop policy if exists location_points_own on public.location_points;
create policy location_points_own on public.location_points
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create index if not exists idx_location_points_device
  on public.location_points (owner_id, device_id, epoch_s desc);
