-- Least privilege for the API roles, and bounded writes to the shared catalog.
--
-- Defence in depth, not a breach being closed. Measured on the live project on
-- 2026-10-01 (has_function_privilege / information_schema.role_table_grants):
--
--   * can_read_vehicle(uuid) - SECURITY DEFINER - executable by PUBLIC, anon
--     and authenticated.
--   * purge_old_samples(int) executable by PUBLIC, anon and authenticated, with
--     no lower bound on keep_days.
--   * anon and authenticated hold TRUNCATE on every table in public.
--   * battery_catalog accepts any value in any spec column from any signed-in
--     account, though the app only ever writes values its parser bounded.
--
-- ⚠️ REVOKING FROM THE NAMED ROLES ALONE DOES NOTHING. Every role is a member of
-- PUBLIC, and both functions carry a PUBLIC grant (`=X/postgres` in proacl), so
-- `revoke ... from anon` leaves anon executing through the inherited grant. Each
-- revoke below names PUBLIC first.
--
-- Not decided here, because they are product calls for Chris: whether fleet
-- sharing (vehicle_shares + can_read_vehicle) stays at all; whether the catalog
-- insert policy should exclude unconfirmed or anonymous accounts; whether
-- anonymous sign-ins are disabled in Auth settings.

-- ---------------------------------------------------------------------------
-- (1) can_read_vehicle - keep it for authenticated, take it from everyone else
-- ---------------------------------------------------------------------------
-- ⚠️ authenticated MUST KEEP EXECUTE. Six SELECT policies call this function
-- (vehicles, devices, batteries, crank_events, alerts, waveforms). Postgres
-- checks EXECUTE when the policy expression is initialised, not when the OR
-- reaches it, so revoking it from authenticated would fail every read of those
-- six tables for their own OWNERS with "permission denied for function".
--
-- Consequence for anon, deliberately accepted: a SELECT on those six tables
-- made with the bare publishable key and no session now errors instead of
-- returning zero rows. The app never reads them without a session; the account
-- wall has been in front of every query since it landed.
revoke execute on function public.can_read_vehicle(uuid) from public, anon;
grant  execute on function public.can_read_vehicle(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- (2) purge_old_samples - a retention helper nobody but the operator calls
-- ---------------------------------------------------------------------------
-- Same signature, same invoker rights, same body, plus a floor. A negative
-- keep_days turned the predicate into "epoch_s < now() + N days", i.e. every
-- row; a retention helper should not accept a window that deletes the future,
-- whoever calls it. RLS already confined a caller to their own rows (and
-- samples_owner lets an owner delete those directly), so the revoke is about
-- the exposed surface, not a privilege escalation.
create or replace function public.purge_old_samples(keep_days int default 30)
returns bigint
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare n bigint;
begin
  keep_days := greatest(coalesce(keep_days, 30), 1);
  delete from public.samples
   where epoch_s < extract(epoch from now() - make_interval(days => keep_days));
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke execute on function public.purge_old_samples(int) from public, anon, authenticated;
grant  execute on function public.purge_old_samples(int) to service_role;

-- ---------------------------------------------------------------------------
-- (3) TRUNCATE - never an API operation
-- ---------------------------------------------------------------------------
-- ⚠️ TRUNCATE BYPASSES ROW LEVEL SECURITY. It is not a row operation, so no
-- policy is consulted: a role holding it empties the WHOLE table, every owner's
-- rows at once. PostgREST exposes no truncate verb today, which is the only
-- reason this was not exploitable - the grant itself should not exist.
revoke truncate on all tables in schema public from anon, authenticated;

-- ⚠️ AND TABLES CREATED LATER WOULD RE-ACQUIRE IT. Supabase's default privileges
-- grant ALL on new public tables to anon and authenticated. ALTER DEFAULT
-- PRIVILEGES applies only to objects created by the role it names; every table
-- in public is owned by postgres (pg_tables.tableowner, checked 2026-10-01),
-- which is the role `supabase db push` runs as. supabase_admin carries the same
-- default grant (pg_default_acl, 2026-10-01) and postgres cannot change another
-- role's defaults; nothing in this project creates tables as supabase_admin.
alter default privileges for role postgres in schema public revoke truncate on tables from anon, authenticated;

-- ---------------------------------------------------------------------------
-- (4) battery_catalog - the same plausibility bounds the client parser applies
-- ---------------------------------------------------------------------------
-- ⚠️ THE SAME RULE, WRITTEN TWICE, PINNED TOGETHER. These are BOUNDS in
-- src/domain/productLookup.ts (cca 100-1500, ah 20-300, rc 30-400), inclusive at
-- both ends like inRange() there; privilegeHygiene.test.ts fails if the two
-- differ. A value outside them is a parse error, not a battery - and a catalog
-- row is shared, so one fabricated 1200 CCA nameplate would be handed to every
-- account that scans that barcode afterwards and read as health for ever.
-- The live table held one row, all specs null, when this was written.
--
-- chemistry's range lives in 20261001150000_chemistry_check.sql with the
-- matching constraint on batteries, so the two are added (and reviewed) together.
--
-- NOT VALID then VALIDATE: the add takes only a brief lock and the validate
-- scans without blocking writes; on a one-row table both are instant, and the
-- form is kept so every CHECK in this schema is added the same way.
alter table public.battery_catalog drop constraint if exists battery_catalog_rated_cca_range;
alter table public.battery_catalog add constraint battery_catalog_rated_cca_range
  check (rated_cca is null or rated_cca between 100 and 1500) not valid;
alter table public.battery_catalog validate constraint battery_catalog_rated_cca_range;

alter table public.battery_catalog drop constraint if exists battery_catalog_rated_ah_range;
alter table public.battery_catalog add constraint battery_catalog_rated_ah_range
  check (rated_ah is null or rated_ah between 20 and 300) not valid;
alter table public.battery_catalog validate constraint battery_catalog_rated_ah_range;

alter table public.battery_catalog drop constraint if exists battery_catalog_reserve_min_range;
alter table public.battery_catalog add constraint battery_catalog_reserve_min_range
  check (reserve_min is null or reserve_min between 30 and 400) not valid;
alter table public.battery_catalog validate constraint battery_catalog_reserve_min_range;

-- ---------------------------------------------------------------------------
-- (5) synced_at means FIRST mirrored
-- ---------------------------------------------------------------------------
-- sync.ts never sends the column, so it takes its default on INSERT and an
-- upsert that UPDATEs leaves it alone. On 2026-09-30 one device row read
-- synced_at 2026-09-29 00:38 against last_seen_at 2026-09-30 03:28 - an analyst
-- reading it as recency is a day wrong. Documented rather than "fixed" with an
-- update trigger: sync re-sends whole windows every run, so a trigger would make
-- it "last re-sent", which is not "last changed" either.
comment on column public.vehicles.synced_at is
  'Time this row was FIRST mirrored (insert). Not updated by later upserts; use last_seen_at / epoch columns for recency.';
comment on column public.devices.synced_at is
  'Time this row was FIRST mirrored (insert). Not updated by later upserts; use last_seen_at / epoch columns for recency.';
comment on column public.batteries.synced_at is
  'Time this row was FIRST mirrored (insert). Not updated by later upserts; use last_seen_at / epoch columns for recency.';
comment on column public.crank_events.synced_at is
  'Time this row was FIRST mirrored (insert). Not updated by later upserts; use last_seen_at / epoch columns for recency.';
comment on column public.sample_rollups.synced_at is
  'Time this row was FIRST mirrored (insert). Not updated by later upserts; use last_seen_at / epoch columns for recency.';
comment on column public.alerts.synced_at is
  'Time this row was FIRST mirrored (insert). Not updated by later upserts; use last_seen_at / epoch columns for recency.';
comment on column public.waveforms.synced_at is
  'Time this row was FIRST mirrored (insert). Not updated by later upserts; use last_seen_at / epoch columns for recency.';
comment on column public.samples.synced_at is
  'Time this row was FIRST mirrored (insert). Not updated by later upserts; use last_seen_at / epoch columns for recency.';
comment on column public.ocv_readings.synced_at is
  'Time this row was FIRST mirrored (insert). Not updated by later upserts; use last_seen_at / epoch columns for recency.';
