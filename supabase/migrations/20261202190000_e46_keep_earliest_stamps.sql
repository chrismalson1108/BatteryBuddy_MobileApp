-- OPEN_WORK E46: a push never moves a creation or archive stamp LATER.
--
-- NOT APPLIED. NEEDS CHRIS. Written for him to push (`supabase db push`, docs/SUPABASE.md) if he wants the server to
-- hold this line too. The app does not depend on it: from the E46 build every device restores the cloud's stamps,
-- adopts the EARLIEST created_at any copy holds, and takes archived_at from the newer edit (src/lib/sync.ts,
-- src/db/index.ts adoptVehicleTimestamps / adoptBatteryFromCloud / upsertDevice).
--
-- Why. A fresh install's restore stamped every vehicle, board and battery with the restoring device's clock, and its
-- push sent the stamps back: guard_stale_row_update (20261002050000) lets an EQUAL updated_at through, and devices
-- have no updated_at at all. On 2026-12-02 the iPad's first session (TestFlight build 11's built-in JS 50) rewrote the
-- created_at of all 8 of Chris's vehicles and the archived_at of the 6 archived ones to 17:52:00Z; at ~18:55Z a JS 81
-- phone holding stamps from the account's first JS 50 restore (2026-11-11 01:54:09Z) rewrote them again, and every
-- board's created_at, and battery d836d453's. Phones on JS 81 and older will keep doing this until they update.
--
-- The rule: created_at only ever moves earlier - the earliest stamp any copy holds is the creation - and an archive
-- stamp, while the row stays archived, only ever moves earlier too. Unarchiving (NULL) and re-archiving later still
-- work: the stamp is compared only when both the stored and the pushed row are archived.
--
-- Fires after trg_guard_stale_* (BEFORE triggers run in name order), so a stale copy is first reverted whole.

create or replace function public.keep_earliest_vehicle_stamps()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.created_at := least(old.created_at, new.created_at);
  if old.archived_at is not null and new.archived_at is not null then
    new.archived_at := least(old.archived_at, new.archived_at);
  end if;
  return new;
end
$$;

comment on function public.keep_earliest_vehicle_stamps() is
  'BEFORE UPDATE on vehicles: created_at never moves later; while the row stays archived, archived_at never moves later. E46, 20261202190000.';

create or replace function public.keep_earliest_created_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.created_at := least(old.created_at, new.created_at);
  return new;
end
$$;

comment on function public.keep_earliest_created_at() is
  'BEFORE UPDATE on devices and batteries: created_at never moves later (a restore''s clock never replaces the original). E46, 20261202190000.';

drop trigger if exists trg_keep_earliest_vehicle_stamps on public.vehicles;
create trigger trg_keep_earliest_vehicle_stamps
  before update on public.vehicles
  for each row execute function public.keep_earliest_vehicle_stamps();

drop trigger if exists trg_keep_earliest_device_created on public.devices;
create trigger trg_keep_earliest_device_created
  before update on public.devices
  for each row execute function public.keep_earliest_created_at();

drop trigger if exists trg_keep_earliest_battery_created on public.batteries;
create trigger trg_keep_earliest_battery_created
  before update on public.batteries
  for each row execute function public.keep_earliest_created_at();
