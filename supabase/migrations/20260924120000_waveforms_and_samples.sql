-- The waveform is the measurement; the summary is six numbers about it.
--
-- crank_events mirrors vRest, vMin, iPeak, duration, Rint and temperature — a
-- 2-second event sampled at 3906 SPS, reduced to six scalars. The SHAPE of the
-- dip is what the product is actually for: how fast it fell, whether it
-- recovered between compression strokes, where the current peaked against the
-- voltage. That lived only in the phone's SQLite, so it was one reinstall or
-- one lost handset away from gone, and a second phone could never see it.
--
-- ⚠️ RAW SAMPLES ARE STILL DELIBERATELY BOUNDED, AND THE ORIGINAL REASONING
-- HOLDS. The init migration's comment says raw samples stay on the phone
-- because a device logging every minute produces half a million rows a year
-- and the long-range charts read the rollups anyway. That is right for the
-- charts and wrong for a specific case it did not consider: the slow log around
-- a crank, and any window an engineer wants to inspect at full resolution.
-- So samples are mirrored but the table is explicitly a WINDOW store, not an
-- archive — `purge_old_samples()` keeps 30 days, and the rollups remain the
-- thing the long-range charts read.

-- ---------------------------------------------------------------------------
-- waveforms — one row per crank, points stored as a compact jsonb array
-- ---------------------------------------------------------------------------
-- The points are [tMs, volts, amps] triples, which is exactly how the phone
-- already packs them into its own waveforms table. Keeping the same shape means
-- the sync is a copy rather than a transform, and a transform is where a unit
-- error would enter — this codebase has already shipped one of those
-- (centivolts vs millivolts) on this exact data path.
create table if not exists public.waveforms (
  owner_id   uuid not null references auth.users(id) on delete cascade,
  device_id  text not null,
  seq        bigint not null,
  points     jsonb  not null,
  n_points   int    not null,
  synced_at  timestamptz not null default now(),
  -- Matches crank_events' key so a waveform and its summary are addressed the
  -- same way, and so re-syncing can never double-write.
  primary key (owner_id, device_id, seq)
);

-- A waveform without its crank is not meaningful, and a crank that is deleted
-- should not leave one behind.
alter table public.waveforms
  drop constraint if exists waveforms_crank_fk;
alter table public.waveforms
  add constraint waveforms_crank_fk
  foreign key (owner_id, device_id, seq)
  references public.crank_events(owner_id, device_id, seq) on delete cascade;

-- ---------------------------------------------------------------------------
-- samples — the slow log at full resolution, kept for a bounded window
-- ---------------------------------------------------------------------------
create table if not exists public.samples (
  owner_id  uuid not null references auth.users(id) on delete cascade,
  device_id text not null,
  epoch_s   bigint not null,
  volts     double precision not null,
  amps      double precision not null,
  temp_c    double precision,
  soc       double precision,
  synced_at timestamptz not null default now(),
  -- ⚠️ THE SAME KEY THE PHONE USES, AND IT HAS A KNOWN COLLISION. On the phone
  -- this is PRIMARY KEY (device_id, epoch_s) with INSERT OR IGNORE, and the
  -- firmware wrote epoch_s = 0 for every row logged before its first time sync
  -- — so all of those collapsed onto one row and the rest were silently
  -- discarded. Firmware 4847281 persists the clock as a monotonic floor so 0 is
  -- no longer produced after the first-ever sync, but rows already on a phone
  -- from before that build still carry it. Those are filtered at push rather
  -- than being allowed to overwrite one another up here.
  primary key (owner_id, device_id, epoch_s)
);
create index if not exists idx_samples_owner_time on public.samples(owner_id, device_id, epoch_s desc);
create index if not exists idx_waveforms_owner on public.waveforms(owner_id, device_id, seq desc);

-- ---------------------------------------------------------------------------
-- RLS — identical shape to crank_events: the owner, plus anyone the vehicle is
-- shared with through the battery that crank belongs to.
-- ---------------------------------------------------------------------------
alter table public.waveforms enable row level security;
alter table public.samples   enable row level security;

drop policy if exists waveforms_select on public.waveforms;
create policy waveforms_select on public.waveforms for select
  using (owner_id = auth.uid()
         or exists (
              select 1 from public.crank_events c
                join public.batteries b on b.id = c.battery_id
               where c.owner_id = waveforms.owner_id
                 and c.device_id = waveforms.device_id
                 and c.seq = waveforms.seq
                 and public.can_read_vehicle(b.vehicle_id)));

drop policy if exists waveforms_write on public.waveforms;
create policy waveforms_write on public.waveforms for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Samples are not shared: they are a continuous record of where a vehicle's
-- electrical system was, minute by minute, which is a different disclosure from
-- "here is how this battery cranked". A share is for the battery's health.
drop policy if exists samples_owner on public.samples;
create policy samples_owner on public.samples for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- ---------------------------------------------------------------------------
-- retention
-- ---------------------------------------------------------------------------
-- ⚠️ CALLED BY NOTHING YET, ON PURPOSE. Wiring this to pg_cron without anyone
-- watching it is how a delete job quietly runs against the wrong window; and a
-- table that grows for a few months at four testers' volume is not a problem
-- worth a scheduler. It is defined here so the retention rule lives next to the
-- table it bounds rather than in somebody's head.
create or replace function public.purge_old_samples(keep_days int default 30)
returns bigint
language plpgsql
security invoker
set search_path = public
as $$
declare n bigint;
begin
  delete from public.samples
   where epoch_s < extract(epoch from now() - make_interval(days => keep_days));
  get diagnostics n = row_count;
  return n;
end;
$$;


-- ---------------------------------------------------------------------------
-- ocv_readings — rested open-circuit voltage over time
-- ---------------------------------------------------------------------------
-- ⚠️ THE ONLY DIRECT READ OF STATE OF CHARGE THIS PRODUCT HAS, AND IT WAS BEING
-- COMPUTED AND DISCARDED. socFromOcv() has always existed and the coulomb
-- counter is corrected against it every frame, but nothing kept the readings -
-- so "is this battery holding charge worse than it did in March" was
-- unanswerable. That is a different failure from the one the crank test sees:
-- internal resistance catches plate degradation, OCV drift catches sulfation
-- and self-discharge, and a battery can fail the second while passing the first.
--
-- Rows are sparse by construction: one is written only after the battery has
-- genuinely rested, bounded against what is already stored.
create table if not exists public.ocv_readings (
  owner_id  uuid not null references auth.users(id) on delete cascade,
  device_id text not null,
  epoch_s   bigint not null,
  volts     double precision not null,
  temp_c    double precision,
  -- Stored, not recomputed on read: a later change to the chemistry curve must
  -- not silently rewrite what the app told the user at the time.
  soc       double precision,
  -- How long the battery had been quiet. The reading's trustworthiness depends
  -- on it - 30 minutes is usable, 4 hours is settled - and a consumer has to be
  -- able to tell them apart rather than treating every row as equal.
  rested_s  integer not null,
  synced_at timestamptz not null default now(),
  primary key (owner_id, device_id, epoch_s)
);
create index if not exists idx_ocv_owner_time on public.ocv_readings(owner_id, device_id, epoch_s desc);

alter table public.ocv_readings enable row level security;

-- Not shared, for the same reason samples are not: a continuous record of where
-- a vehicle has been electrically is a different disclosure from "here is how
-- this battery cranked". A share is for the battery's health.
drop policy if exists ocv_owner on public.ocv_readings;
create policy ocv_owner on public.ocv_readings for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
