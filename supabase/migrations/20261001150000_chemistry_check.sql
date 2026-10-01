-- A chemistry value the app cannot interpret can no longer be stored.
--
-- ⚠️ ONE OUT-OF-RANGE ROW COULD THROW INSIDE THE FLEET RENDER. chemistry is a
-- smallint holding the wire enum (Flooded 0, AGM 1, EFB 2, Gel 3 - see
-- Chemistry in src/device/contract.ts), and the app indexed its OCV table by it
-- directly, so a 5 pulled from here read t[0] of undefined (a TypeError, not a
-- wrong number) wherever that battery's state of charge was computed. The app now refuses an
-- unknown chemistry rather than guessing a Flooded number for it (APP-CHEM);
-- this is the other end, so the value cannot be written in the first place.
--
-- batteries.chemistry is NOT NULL with default 0, so it is a plain range.
-- battery_catalog.chemistry is nullable on purpose: a cached negative lookup
-- has every spec NULL, and a listing that names no chemistry has none.
--
-- The lead counted 0 rows outside 0..3 in either table on 2026-10-01, so the
-- VALIDATE succeeds; NOT VALID then VALIDATE keeps the lock on the add brief.
-- privilegeHygiene.test.ts derives the expected range from the Chemistry enum,
-- so a new chemistry cannot ship without widening these.

alter table public.batteries drop constraint if exists batteries_chemistry_range;
alter table public.batteries add constraint batteries_chemistry_range
  check (chemistry between 0 and 3) not valid;
alter table public.batteries validate constraint batteries_chemistry_range;

alter table public.battery_catalog drop constraint if exists battery_catalog_chemistry_range;
alter table public.battery_catalog add constraint battery_catalog_chemistry_range
  check (chemistry is null or chemistry between 0 and 3) not valid;
alter table public.battery_catalog validate constraint battery_catalog_chemistry_range;

comment on column public.batteries.chemistry is
  'Wire enum: 0 Flooded, 1 AGM, 2 EFB, 3 Gel (Chemistry in src/device/contract.ts). Constrained to 0..3; never renumber.';
comment on column public.battery_catalog.chemistry is
  'Wire enum: 0 Flooded, 1 AGM, 2 EFB, 3 Gel, or NULL when the listing did not say. Constrained to 0..3.';
