-- E46 (2026-12-02): creation and archive stamps never move later, and Chris's 8 vehicles get back the earliest
-- stamps any copy has held.
--
-- WHAT HAPPENED (every read below is a bb-read of public.vehicles; OPEN_WORK E46 holds the account)
--   17:52Z  Chris's iPad ran JS build 50 on its first launch: the bundle embedded in TestFlight build 11. Its
--           restore stamped "now" (1796233920) into created_at and updated_at of all 8 vehicles, and into archived_at
--           of the 6 archived ones. It pushed them, and its newer updated_at passed guard_stale_row_update.
--   ~18:55Z A JS 81 phone pushed its own stamps under that same updated_at: 1794362049, from the account's first
--           JS 50 restore on 2026-11-11. It also pushed every board's created_at, and battery d836d453's.
--   ~19:50Z A third device pushed yet another set, again under the same updated_at.
--   Why each of these passed:
--   - JS 81's pull adopts a newer row's editable fields and its updated_at, but never created_at and never the
--     archived_at value (src/lib/sync.ts:452-462).
--   - Its push sends both (src/lib/sync.ts:1681-1689).
--   - guard_stale_row_update (20261002050000) lets an EQUAL updated_at through.
--   - devices have no updated_at at all.
--
-- WHY "EARLIEST WINS"
--   Every mechanism that rewrites these stamps writes a LATER time than the truth:
--   - a restore stamps the restoring device's "now" (createVehicle, archiveVehicle, createBattery, upsertDevice);
--   - a pull that applies another phone's archive stamps the pulling phone's clock. Four vehicles share the second
--     1793809063 that way, while the earlier copies are five separate taps on 11-04, 13:19:06-13:19:28Z:
--     1793798346, 1793798353, 1793798358, 1793798363 and 1793798368.
--   So the earliest stamp any copy holds is the best one, and a device holding an earlier copy can still repair a row.
--
-- THE RULES (BEFORE UPDATE; they fire after the trg_guard_stale_* triggers, because BEFORE triggers run in name
-- order, so a stale copy is first reverted whole; nothing here raises, so no device's sync ever fails)
--   vehicles (trg_keep_earliest_vehicle_stamps):
--     - created_at := least(old, new).
--     - While the stored and the pushed row are both archived: archived_at := least(old, new).
--     - Otherwise, an update with the SAME updated_at (the same edit sent again) cannot archive or unarchive.
--     - Archiving (NULL to a time) and unarchiving (a time to NULL) with a newer updated_at pass as before, and so do
--       name, make, model, year, vin, plate, color, deleted_at, merged_into and updated_at.
--     - Known limit: an unarchive and re-archive that reach the cloud in ONE push (inside one sync window) arrive as
--       "time to time", so the cloud keeps the earlier archive time.
--   devices and batteries (trg_keep_earliest_device_created, trg_keep_earliest_battery_created):
--     - created_at := least(old, new).
--     - The batteries rule is independent of trg_keep_battery_removal (20261120150000).
--   To change a stamp against these rules by hand, disable the trigger inside a transaction (docs/SUPABASE.md).
--
-- THE RESTORE (vehicles only, Chris's 8)
--   Each stamp becomes the earliest value any copy has shown. Sources:
--   - bb-reads at 17:53:59Z, 18:01:49Z, 18:07Z, 18:08Z, 19:33:49Z, 19:51Z and 19:56:16Z on 12-02;
--   - a bb-read at 2026-11-05 02:19:02Z, which holds Lukesmobile's and LukesmobileN16's archive taps;
--   - the 2026-10-20 snapshot.
--   These are the earliest copies, not proven creation times. Millennium Falcon's created_at (1790313080) is still
--   453 s after the row's own first-mirror time (synced_at 2026-09-25T05:03:47Z = 1790312627). No copy holds
--   anything earlier, so no value is invented for it.
--   The iPad's 1796233920 is never a candidate. The update uses least() only, so it can never move a stamp later and
--   is correct whatever a device pushes before it runs. updated_at becomes now(), so every pull sees a newer row.
--   PRE-IMAGE, bb-read 19:56:16Z, created_at / archived_at (updated_at 1796233920 on all 8):
--     73e9bd17 Bat test           1794960474 / 1796061644
--     ca558784 Luke v2.2          1793300884 / null
--     bbcc5655 Lukesmobile        1790642456 / 1793885762
--     98e13d4a LukesmobileN16     1792713847 / 1793857743
--     9c391b00 Millennium Falcon  1790313080 / 1793798358
--     a948a1f9 Silverback Corolla 1794358255 / null
--     d8687fe6 Toyota grandpa car 1790286195 / 1793798363
--     46e41a8e V2 PCB CAMRY       1793234712 / 1793798346
--
-- ROLLBACK, as a new forward migration (never delete this file; its history row would break every later push):
--   drop trigger if exists trg_keep_earliest_vehicle_stamps on public.vehicles;
--   drop trigger if exists trg_keep_earliest_device_created on public.devices;
--   drop trigger if exists trg_keep_earliest_battery_created on public.batteries;
--   drop function if exists public.keep_earliest_vehicle_stamps();
--   drop function if exists public.keep_earliest_created_at();
--   then, with the vehicle trigger dropped, set the pre-image above with updated_at = now().
--
-- This supersedes 20261202190000_e46_keep_earliest_stamps.sql in PR #149, which was never applied. It keeps that
-- file's rule and names, and adds the equal-updated_at archive guard.
-- Approved by Chris on 2026-12-02: "I give you permission to proceed with all the decisions you gave to me."

-- The restore. It is least() only, keyed on id and owner.
update public.vehicles as v
   set created_at  = least(v.created_at, f.created_at),
       archived_at = case when v.archived_at is not null and f.archived_at is not null
                          then least(v.archived_at, f.archived_at) else v.archived_at end,
       updated_at  = extract(epoch from now())::bigint
  from (values
    ('73e9bd17-de39-41bf-a1f8-78eb0f36921f'::uuid, 1794937567::bigint, 1796061644::bigint),  -- Bat test (archived)
    ('ca558784-c258-4665-9dbc-5a0746aa5190'::uuid, 1793300884::bigint, null::bigint),        -- Luke v2.2
    ('bbcc5655-0fa8-4dbe-b80a-b1a21cbe1475'::uuid, 1790642444::bigint, 1793798368::bigint),  -- Lukesmobile (archived)
    ('98e13d4a-6d29-4051-aa0c-fc924875aded'::uuid, 1792713608::bigint, 1793798353::bigint),  -- LukesmobileN16 (archived)
    ('9c391b00-18bc-4bff-8221-6b62f84dbbe8'::uuid, 1790313080::bigint, 1793798358::bigint),  -- Millennium Falcon (archived)
    ('a948a1f9-1ff7-4514-92c9-98aa97af9d71'::uuid, 1794358255::bigint, null::bigint),        -- Silverback Corolla
    ('d8687fe6-c949-44f5-91b7-e93d7607398c'::uuid, 1790286195::bigint, 1793798363::bigint),  -- Toyota grandpa car (archived)
    ('46e41a8e-a082-47a1-89d4-8800ce133862'::uuid, 1793234397::bigint, 1793798346::bigint)   -- V2 PCB CAMRY (archived)
  ) as f(id, created_at, archived_at)
 where v.id = f.id
   and v.owner_id = 'd77728b9-a80a-4036-9af0-b9ae5c0d0034'::uuid;

create or replace function public.keep_earliest_vehicle_stamps()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.created_at := least(old.created_at, new.created_at);
  if old.archived_at is not null and new.archived_at is not null then
    new.archived_at := least(old.archived_at, new.archived_at);
  elsif new.updated_at = old.updated_at then
    new.archived_at := old.archived_at;
  end if;
  return new;
end
$$;

comment on function public.keep_earliest_vehicle_stamps() is
  'BEFORE UPDATE on vehicles: created_at never moves later; while the row stays archived, archived_at never moves later; an update with an equal updated_at cannot archive or unarchive. E46, 20261202210000.';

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
  'BEFORE UPDATE on devices and batteries: created_at never moves later (a restore''s clock never replaces the original). E46, 20261202210000.';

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
