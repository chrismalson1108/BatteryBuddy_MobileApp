-- BatteryBuddy cloud mirror.
--
-- The phone is the source of truth and the transport of record: the device
-- never talks to this database. These tables mirror what is already in the
-- app's local SQLite so that (a) a fleet is visible from more than one phone,
-- and (b) a replacement notification can fire when the owner has NOT been near
-- the vehicle. Both are things a phone-only design genuinely cannot do.
--
-- The column names and types deliberately match src/db/schema.ts one-for-one,
-- so the sync layer is a column copy rather than a translation.

-- ---------------------------------------------------------------------------
-- vehicles
-- ---------------------------------------------------------------------------
create table if not exists public.vehicles (
  id          uuid primary key,
  owner_id    uuid not null references auth.users(id) on delete cascade,
  name        text not null,
  make        text,
  model       text,
  year        int,
  vin         text,
  plate       text,
  color       text,
  created_at  bigint not null,
  updated_at  bigint not null,
  deleted_at  bigint,
  synced_at   timestamptz not null default now()
);
create index if not exists idx_vehicles_owner on public.vehicles(owner_id, updated_at desc);

-- ---------------------------------------------------------------------------
-- devices
-- ---------------------------------------------------------------------------
create table if not exists public.devices (
  device_id       text primary key,
  owner_id        uuid not null references auth.users(id) on delete cascade,
  vehicle_id      uuid references public.vehicles(id) on delete set null,
  label           text,
  firmware        text,
  hardware        text,
  transport       text not null default 'ble',
  last_seen_at    bigint,
  -- The ESP32 has no battery-backed RTC, so wall clock is derived from this
  -- pairing rather than stored on the device. Mirrored so a second phone can
  -- date the same events identically.
  clock_epoch_s   bigint,
  clock_uptime_ms bigint,
  created_at      bigint not null,
  synced_at       timestamptz not null default now()
);
create index if not exists idx_devices_owner on public.devices(owner_id);
create index if not exists idx_devices_vehicle on public.devices(vehicle_id);

-- ---------------------------------------------------------------------------
-- batteries — a HISTORY, not a property of the vehicle
-- ---------------------------------------------------------------------------
create table if not exists public.batteries (
  id                   uuid primary key,
  owner_id             uuid not null references auth.users(id) on delete cascade,
  vehicle_id           uuid not null references public.vehicles(id) on delete cascade,
  device_id            text,
  chemistry            smallint not null default 0,
  rated_cca            int,
  rated_ah             int,
  reserve_capacity_min int,
  group_size           text,
  brand                text,
  part_number          text,
  barcode_raw          text,
  date_code            text,
  manufactured_at      bigint,
  installed_at         bigint,
  -- Replacing a battery stamps removed_at and inserts a NEW row, so a fresh
  -- battery starts a clean health record instead of being averaged against a
  -- dead one's baseline.
  removed_at           bigint,
  baseline_resistance  double precision,
  baseline_source      text,
  notes                text,
  created_at           bigint not null,
  updated_at           bigint not null,
  synced_at            timestamptz not null default now()
);
create index if not exists idx_batteries_vehicle on public.batteries(vehicle_id, removed_at);

-- ---------------------------------------------------------------------------
-- crank events
-- ---------------------------------------------------------------------------
create table if not exists public.crank_events (
  owner_id     uuid not null references auth.users(id) on delete cascade,
  device_id    text not null,
  seq          bigint not null,
  battery_id   uuid references public.batteries(id) on delete set null,
  epoch_s      bigint,
  uptime_ms    bigint,
  v_rest       double precision not null,
  v_min        double precision not null,
  i_peak       double precision not null,
  duration_ms  int,
  r_int        double precision,
  cca_est      int,
  temp_c       double precision,
  sample_count int,
  flags        int not null default 0,
  synced_at    timestamptz not null default now(),
  -- (device, seq) is the device's own identity for the event, which makes the
  -- upsert idempotent: re-syncing the same events can never double-count them.
  primary key (device_id, seq)
);
create index if not exists idx_cranks_owner_time on public.crank_events(owner_id, epoch_s desc);
create index if not exists idx_cranks_battery on public.crank_events(battery_id, epoch_s desc);

-- ---------------------------------------------------------------------------
-- hourly rollups (raw samples stay on the phone; only rollups are mirrored)
-- ---------------------------------------------------------------------------
create table if not exists public.sample_rollups (
  owner_id  uuid not null references auth.users(id) on delete cascade,
  device_id text not null,
  hour_s    bigint not null,
  v_min double precision, v_max double precision, v_avg double precision,
  a_min double precision, a_max double precision, a_avg double precision,
  temp_avg  double precision,
  soc_avg   double precision,
  n         int not null,
  synced_at timestamptz not null default now(),
  primary key (device_id, hour_s)
);
create index if not exists idx_rollups_owner on public.sample_rollups(owner_id, hour_s desc);

-- ---------------------------------------------------------------------------
-- alerts
-- ---------------------------------------------------------------------------
create table if not exists public.alerts (
  id              uuid primary key,
  owner_id        uuid not null references auth.users(id) on delete cascade,
  vehicle_id      uuid references public.vehicles(id) on delete cascade,
  device_id       text,
  kind            text not null,
  severity        text not null check (severity in ('info','warn','critical')),
  title           text not null,
  body            text,
  created_at      bigint not null,
  acknowledged_at bigint,
  snoozed_until   bigint,
  notified_at     bigint,
  synced_at       timestamptz not null default now()
);
create index if not exists idx_alerts_open
  on public.alerts(owner_id, acknowledged_at, created_at desc);

-- ---------------------------------------------------------------------------
-- fleet sharing
-- ---------------------------------------------------------------------------
create table if not exists public.vehicle_shares (
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  viewer_id  uuid not null references auth.users(id) on delete cascade,
  role       text not null default 'viewer' check (role in ('viewer','manager')),
  created_at timestamptz not null default now(),
  primary key (vehicle_id, viewer_id)
);

-- Push tokens, for the alerts a phone-only design cannot deliver.
create table if not exists public.push_tokens (
  token      text primary key,
  owner_id   uuid not null references auth.users(id) on delete cascade,
  platform   text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Row level security
--
-- Every table is owner-scoped. Shared vehicles get read-only visibility through
-- vehicle_shares. There is no policy anywhere that lets one user write another
-- user's rows: a fleet manager can SEE a vehicle, never edit its history.
-- ---------------------------------------------------------------------------
alter table public.vehicles       enable row level security;
alter table public.devices        enable row level security;
alter table public.batteries      enable row level security;
alter table public.crank_events   enable row level security;
alter table public.sample_rollups enable row level security;
alter table public.alerts         enable row level security;
alter table public.vehicle_shares enable row level security;
alter table public.push_tokens    enable row level security;

-- SECURITY DEFINER + a stable search_path: without the search_path pin this is
-- a privilege-escalation vector, because the caller could shadow the tables it
-- reads.
create or replace function public.can_read_vehicle(v_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.vehicles v
     where v.id = v_id and v.owner_id = auth.uid()
  ) or exists (
    select 1 from public.vehicle_shares s
     where s.vehicle_id = v_id and s.viewer_id = auth.uid()
  );
$$;

-- vehicles
drop policy if exists vehicles_select on public.vehicles;
create policy vehicles_select on public.vehicles for select
  using (owner_id = auth.uid() or public.can_read_vehicle(id));
drop policy if exists vehicles_write on public.vehicles;
create policy vehicles_write on public.vehicles for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- everything else: owner writes, shared users read through the vehicle
drop policy if exists devices_select on public.devices;
create policy devices_select on public.devices for select
  using (owner_id = auth.uid() or (vehicle_id is not null and public.can_read_vehicle(vehicle_id)));
drop policy if exists devices_write on public.devices;
create policy devices_write on public.devices for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists batteries_select on public.batteries;
create policy batteries_select on public.batteries for select
  using (owner_id = auth.uid() or public.can_read_vehicle(vehicle_id));
drop policy if exists batteries_write on public.batteries;
create policy batteries_write on public.batteries for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists cranks_select on public.crank_events;
create policy cranks_select on public.crank_events for select
  using (owner_id = auth.uid()
         or (battery_id is not null and exists (
              select 1 from public.batteries b
               where b.id = battery_id and public.can_read_vehicle(b.vehicle_id))));
drop policy if exists cranks_write on public.crank_events;
create policy cranks_write on public.crank_events for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists rollups_owner on public.sample_rollups;
create policy rollups_owner on public.sample_rollups for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists alerts_select on public.alerts;
create policy alerts_select on public.alerts for select
  using (owner_id = auth.uid() or (vehicle_id is not null and public.can_read_vehicle(vehicle_id)));
drop policy if exists alerts_write on public.alerts;
create policy alerts_write on public.alerts for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- A share row is visible to both parties; only the vehicle's OWNER may create
-- or remove one, so nobody can grant themselves access to someone else's car.
drop policy if exists shares_select on public.vehicle_shares;
create policy shares_select on public.vehicle_shares for select
  using (viewer_id = auth.uid()
         or exists (select 1 from public.vehicles v where v.id = vehicle_id and v.owner_id = auth.uid()));
drop policy if exists shares_write on public.vehicle_shares;
create policy shares_write on public.vehicle_shares for all
  using (exists (select 1 from public.vehicles v where v.id = vehicle_id and v.owner_id = auth.uid()))
  with check (exists (select 1 from public.vehicles v where v.id = vehicle_id and v.owner_id = auth.uid()));

drop policy if exists push_owner on public.push_tokens;
create policy push_owner on public.push_tokens for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Fleet view — one row per vehicle with its current battery and latest crank.
-- ---------------------------------------------------------------------------
create or replace view public.fleet_overview
with (security_invoker = true) as
select
  v.id            as vehicle_id,
  v.owner_id,
  v.name,
  v.make, v.model, v.year,
  b.id            as battery_id,
  b.rated_cca, b.rated_ah, b.chemistry, b.installed_at, b.baseline_resistance,
  d.device_id, d.last_seen_at,
  c.epoch_s       as last_crank_at,
  c.v_min         as last_crank_v_min,
  c.r_int         as last_crank_r_int
from public.vehicles v
left join public.batteries b
  on b.vehicle_id = v.id and b.removed_at is null
left join public.devices d
  on d.vehicle_id = v.id
left join lateral (
  select ce.* from public.crank_events ce
   where ce.battery_id = b.id
   order by ce.epoch_s desc nulls last
   limit 1
) c on true
where v.deleted_at is null;
