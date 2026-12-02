-- ONE-OFF, NOT A MIGRATION. NOT RUN. For Chris to approve and run once, by hand (OPEN_WORK E46, data parity).
--
-- ⚠️ RUN ONLY AFTER THE JS-50 iPAD INSTALL IS DELETED (and, to make it stick, after the guard migration
-- 20261202190000_e46_keep_earliest_stamps.sql is applied or every phone runs the E46 build). A device still holding a
-- restore's stamps pushes them back with an equal updated_at, which guard_stale_row_update (20261002050000) lets
-- through - that is how this damage happened, twice, on 2026-12-02.
--
-- What it repairs. A fresh install's restore stamped every vehicle with the restoring device's clock and its push sent
-- the stamps back:
--   - 17:52:00Z (1796233920): the iPad's first session on TestFlight build 11's built-in bundle (JS 50) set
--     created_at = updated_at = 1796233920 on all 8 of owner d77728b9's vehicles, and archived_at = 1796233920 on the
--     6 archived ones (phase1-parity.md, read 18:01Z / 18:40Z).
--   - ~18:55Z: a JS 81 phone then pushed ITS copies with the same updated_at. Read at 19:12Z: created_at = 1794362049
--     (2026-11-11 01:54:09Z, the first JS 50 restore on the account) on 7 vehicles and archived_at = 1794362049 on 5;
--     Bat test created_at 1794938410, archived_at 1796064606. So the `created_at = 1796233920` guard this fix was
--     specified with would now match nothing. The guard below is instead "the row holds a LATER stamp than the
--     original": it matches every restore stamp seen today, never moves a stamp later, and is idempotent.
--
-- The originals are phase1-parity.md "Needs Chris" item 5 (the cloud as read at 18:01Z), and agree with the batteries'
-- own created_at. archived_at is restored with least(): for Bat test the 19:12Z value 1796064606 (11-30 18:50Z) is
-- EARLIER than phase1's 1796080766 (11-30 23:19Z) - the later one has the shape of a second phone stamping the archive
-- when it pulled it (the pre-E46 pull archived with the pulling phone's clock) - so the earlier is kept.
--
-- updated_at is set to the time of the fix, so every phone pulls the row (last-write-wins on updated_at). Phones on
-- the E46 build then take created_at (only ever earlier) and archived_at from it; phones on JS 81 and older take
-- neither, and would push theirs back - hence the order above.
--
-- ⚠️ RE-READ THE ROWS BEFORE RUNNING: THE CLOUD MOVED AGAIN. Read at 20:04Z, no vehicle holds a restore's stamp any
-- more (updated_at is still 1796233920 on all 8): another phone pushed its own copies, which sit within seconds to
-- hours of the values below and on both sides of them - created_at earlier than the list here on 4 vehicles (Luke
-- v2.2, Silverback Corolla, Toyota grandpa car, Millennium Falcon) and later on 4; archived_at earlier on 5 and later
-- on LukesmobileN16 (1793857743 against 1793809063). least() below only ever moves a stamp earlier, so on that read
-- it changes 4 created_at by 12 s to 5 min and one archive stamp by 13.5 h, and is no longer the repair of a restore.
-- Which copy is the true creation is not known from the rows; decide from the batteries' created_at before running.
--
-- Owner d77728b9-a80a-4036-9af0-b9ae5c0d0034 only; deleted vehicles untouched. Runs as the table owner (SQL editor).

begin;

with fix(id, created_at, archived_at) as (values
  ('bbcc5655-0fa8-4dbe-b80a-b1a21cbe1475'::uuid, 1790642444::bigint, 1793896895::bigint),   -- Lukesmobile
  ('98e13d4a-6d29-4051-aa0c-fc924875aded'::uuid, 1792713608::bigint, 1793809063::bigint),   -- LukesmobileN16
  ('46e41a8e-a082-47a1-89d4-8800ce133862'::uuid, 1793234397::bigint, 1793809063::bigint),   -- V2 PCB CAMRY
  ('ca558784-c258-4665-9dbc-5a0746aa5190'::uuid, 1793301280::bigint, null::bigint),         -- Luke v2.2 (not archived)
  ('a948a1f9-1ff7-4514-92c9-98aa97af9d71'::uuid, 1794358300::bigint, null::bigint),         -- Silverback Corolla (not archived)
  ('d8687fe6-c949-44f5-91b7-e93d7607398c'::uuid, 1790309879::bigint, 1793809063::bigint),   -- Toyota grandpa car
  ('73e9bd17-de39-41bf-a1f8-78eb0f36921f'::uuid, 1794937567::bigint, 1796080766::bigint),   -- Bat test
  ('9c391b00-18bc-4bff-8221-6b62f84dbbe8'::uuid, 1790357257::bigint, 1793809063::bigint)    -- Millennium Falcon
)
update public.vehicles v
   set created_at  = least(v.created_at, f.created_at),
       -- Only a vehicle that IS archived gets an archive stamp, and never a later one than it holds.
       archived_at = case when v.archived_at is null or f.archived_at is null then v.archived_at
                          else least(v.archived_at, f.archived_at) end,
       updated_at  = extract(epoch from now())::bigint
  from fix f
 where v.id = f.id
   and v.owner_id = 'd77728b9-a80a-4036-9af0-b9ae5c0d0034'
   and v.deleted_at is null
   -- GUARDED: only a row still holding a restore's stamp (a later created_at, or a later archive stamp).
   and (v.created_at > f.created_at
        or (v.archived_at is not null and f.archived_at is not null and v.archived_at > f.archived_at));

-- Check before committing: 8 rows, every created_at the original, the 6 archived ones archived at or before the
-- original, Luke v2.2 and the Corolla not archived, updated_at the fix time.
select id, name, created_at, archived_at, updated_at from public.vehicles
 where owner_id = 'd77728b9-a80a-4036-9af0-b9ae5c0d0034' and deleted_at is null order by name;

commit;

-- NOT PART OF THIS FIX, FOR CHRIS'S DECISION: the same ~18:55Z push also rewrote every board's devices.created_at to
-- 1794362049..1794362084 (read 19:12Z; the 18:08Z read had 1790309879..1794335234) and battery d836d453's created_at
-- to 1794362049 (18:08Z: 1793301281). On the E46 build every device adopts the EARLIEST created_at any copy holds,
-- BEFORE its push as well as in the pull (sync.ts adoptCloudMeta: DB.adoptDeviceCreatedAt, DB.adoptBatteryFromCloud,
-- DB.adoptVehicleTimestamps) - without the pre-push step a board row's later stamp overwrote the mirror's original on
-- every sync, because the devices push runs before the pull and sends created_at. Read at 20:04Z the boards already
-- hold earlier stamps than the 18:08Z read (a phone that kept its own pushed them; for example 1c8f5733ce4a
-- 1794332226, 1c8f5733cfae 1793115464) and d836d453's created_at is 1793300884. No statement is proposed for them.
