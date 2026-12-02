-- E46 (2026-12-02): put back the created_at and archived_at of Chris's 8 vehicles, and stop any device moving them
-- again.
--
-- WHAT HAPPENED
--   1. 17:52Z. Chris's iPad ran JS build 50, the bundle embedded in TestFlight build 11, on its first launch.
--      It restored its local database with October rules and stamped "now" (1796233920) into created_at and updated_at
--      of all 8 vehicles, and into archived_at of the 6 archived ones. Its updated_at was newer, so the push landed.
--   2. Between 18:22Z and 19:19Z, a JS 81 phone pushed back its OWN created_at/archived_at under the same updated_at:
--      1794362049 (2026-11-11 01:54:09Z, the stamp of that phone's own first-launch JS 50 restore), and 1794938410 and
--      1796064606 for Bat test.
--      - JS 81's pull adopts a newer row's editable fields and its updated_at, but never created_at and never the
--        archived_at value (src/lib/sync.ts:452-462).
--      - Its push sends both (src/lib/sync.ts:1681-1689).
--      - guard_stale_row_update (20261002050000) passes an EQUAL updated_at.
--      So a restore without a rule would be undone by the next phone sync.
--
-- WHAT THIS DOES, in one transaction
--   A. Restores the values the cloud held before 12-02.
--      - Source: a bb-read at 18:01:49Z, which agrees with a 17:53:59Z snapshot for the four vehicles that snapshot
--        holds.
--      - Only on rows that still carry updated_at 1796233920. Every row's created_at only moves earlier (least).
--      - updated_at becomes now(), so every device's pull sees a newer row.
--      These are "pre-12-02" values, not proven creation times: created_at had already drifted before (OPEN_WORK E46).
--   B. Adds trg_keep_vehicle_dates, BEFORE UPDATE on vehicles. Triggers run in name order, so it runs after
--      trg_guard_stale_vehicle. Its rules:
--      - created_at only ever moves EARLIER: least(old, new). A vehicle is created once, and every overwrite seen so
--        far was a restore stamping a later "now".
--      - An update with the SAME updated_at as the row is the same edit sent again, so it cannot change archived_at.
--      - While a vehicle stays archived, archived_at keeps the value the cloud already has.
--      - Archiving (NULL to a time), unarchiving (a time to NULL) and re-archiving after an unarchive still pass, each
--        carrying a newer updated_at.
--      - name, make, model, year, vin, plate, color, deleted_at, merged_into and updated_at pass exactly as before.
--      - Nothing raises, so no device's sync fails.
--      To change archived_at between two times by hand, disable the trigger inside a transaction, as in docs/SUPABASE.md.
--
-- PRE-IMAGE, read with bb-read at 2026-12-02 19:33:49Z (created_at / archived_at; updated_at 1796233920 on all 8):
--   73e9bd17-de39-41bf-a1f8-78eb0f36921f Bat test           1794938410 / 1796064606
--   ca558784-c258-4665-9dbc-5a0746aa5190 Luke v2.2          1794362049 / null
--   bbcc5655-0fa8-4dbe-b80a-b1a21cbe1475 Lukesmobile        1794362049 / 1794362049
--   98e13d4a-6d29-4051-aa0c-fc924875aded LukesmobileN16     1794362049 / 1794362049
--   9c391b00-18bc-4bff-8221-6b62f84dbbe8 Millennium Falcon  1794362049 / 1794362049
--   a948a1f9-1ff7-4514-92c9-98aa97af9d71 Silverback Corolla 1794362049 / null
--   d8687fe6-c949-44f5-91b7-e93d7607398c Toyota grandpa car 1794362049 / 1794362049
--   46e41a8e-a082-47a1-89d4-8800ce133862 V2 PCB CAMRY       1794362049 / 1794362049
-- ROLLBACK, as a new forward migration:
--   drop trigger if exists trg_keep_vehicle_dates on public.vehicles;
--   drop function if exists public.keep_vehicle_dates();
--   then set the pre-image values with updated_at = now().
--
-- Approved by Chris on 2026-12-02: "I give you permission to proceed with all the decisions you gave to me."
-- Record: OPEN_WORK.md E46.

-- A. The restore. The rule in B does not exist yet, so this passes trg_guard_stale_vehicle only (now() is newer).
update public.vehicles as v
   set created_at  = least(v.created_at, f.created_at),
       archived_at = case when v.archived_at is not null and f.archived_at is not null
                          then f.archived_at else v.archived_at end,
       updated_at  = extract(epoch from now())::bigint
  from (values
    ('73e9bd17-de39-41bf-a1f8-78eb0f36921f'::uuid, 1794937567::bigint, 1796080766::bigint),  -- Bat test (archived)
    ('ca558784-c258-4665-9dbc-5a0746aa5190'::uuid, 1793301280::bigint, null::bigint),        -- Luke v2.2
    ('bbcc5655-0fa8-4dbe-b80a-b1a21cbe1475'::uuid, 1790642444::bigint, 1793896895::bigint),  -- Lukesmobile (archived)
    ('98e13d4a-6d29-4051-aa0c-fc924875aded'::uuid, 1792713608::bigint, 1793809063::bigint),  -- LukesmobileN16 (archived)
    ('9c391b00-18bc-4bff-8221-6b62f84dbbe8'::uuid, 1790357257::bigint, 1793809063::bigint),  -- Millennium Falcon (archived)
    ('a948a1f9-1ff7-4514-92c9-98aa97af9d71'::uuid, 1794358300::bigint, null::bigint),        -- Silverback Corolla
    ('d8687fe6-c949-44f5-91b7-e93d7607398c'::uuid, 1790309879::bigint, 1793809063::bigint),  -- Toyota grandpa car (archived)
    ('46e41a8e-a082-47a1-89d4-8800ce133862'::uuid, 1793234397::bigint, 1793809063::bigint)   -- V2 PCB CAMRY (archived)
  ) as f(id, created_at, archived_at)
 where v.id = f.id
   and v.owner_id = 'd77728b9-a80a-4036-9af0-b9ae5c0d0034'::uuid
   and v.updated_at = 1796233920;

-- B. The rule.
create or replace function public.keep_vehicle_dates()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.created_at := least(old.created_at, new.created_at);
  if new.updated_at = old.updated_at then
    new.archived_at := old.archived_at;
  elsif old.archived_at is not null and new.archived_at is not null then
    new.archived_at := old.archived_at;
  end if;
  return new;
end
$$;

comment on function public.keep_vehicle_dates() is
  'BEFORE UPDATE on vehicles: created_at only moves earlier; archived_at cannot change on a push with an equal updated_at, and keeps the stored value while the vehicle stays archived. E46, 20261202210000.';

-- Fires after trg_guard_stale_vehicle (BEFORE triggers run in name order), so a stale copy is first reverted whole.
drop trigger if exists trg_keep_vehicle_dates on public.vehicles;
create trigger trg_keep_vehicle_dates
  before update on public.vehicles
  for each row execute function public.keep_vehicle_dates();
