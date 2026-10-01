-- Views that leave the simulator out, so an analysis cannot average fake rows.
--
-- ⚠️ 200 OF THE 223 CLOUD CRANKS ARE SIMULATED. They, and 169 of the 11,969
-- samples (every non-NULL samples.soc), belong to device aabbcc010203, transport
-- 'sim', firmware 0.9.0, synced in one batch on 2026-09-24 by an earlier build.
-- Its vehicle is soft-deleted so the app ignores it, but a direct query - mean
-- r_int, cranks per day, an SoH trend - returns a 3.92 mOhm plateau drawn by the
-- simulator. The current build cannot create sim rows and purges local ones on
-- launch; it never touched the cloud. Deleting these rows is Chris's call, so
-- the safe path is a pair of views that exclude them by construction.
--
-- ⚠️ "REAL" MEANS "NOT FROM THE SIMULATOR", NOT "A VALID CRANK". Of the 23 rows
-- crank_events_real returned on 2026-10-01, some are ADC-zero records and some
-- are not cranks at all (one board's seq 1-3 and 5-8); the real crank corpus
-- is about 16. Filter on flags and the app's admission rule as well.
--
-- ⚠️ security_invoker IS REQUIRED, NOT STYLE. A view runs as its owner by
-- default, and the owner (postgres) bypasses RLS, so without it either view
-- would show every signed-in account every owner's cranks and samples. With it,
-- the caller's own crank_events / samples / devices policies apply.
--
-- ⚠️ JOINED ON (owner_id, device_id), the devices primary key since
-- 20260820210000. A device id is unique only within an owner. An INNER join, so
-- a measurement whose device row is missing is excluded rather than presumed
-- real (0 such rows on 2026-10-01: sync pushes devices before measurements).
--
-- ⚠️ c.* IS EXPANDED WHEN THE VIEW IS CREATED. A column added to crank_events
-- or samples later does not appear here until this view is re-created.

create or replace view public.crank_events_real
with (security_invoker = true) as
select c.*
  from public.crank_events c
  join public.devices d on d.owner_id = c.owner_id and d.device_id = c.device_id
 where d.transport <> 'sim';

create or replace view public.samples_real
with (security_invoker = true) as
select s.*
  from public.samples s
  join public.devices d on d.owner_id = s.owner_id and d.device_id = s.device_id
 where d.transport <> 'sim';

comment on view public.crank_events_real is
  'crank_events without rows from a transport = sim device. Use this (or join devices on transport <> sim) for any analysis. Not-sim is not the same as a valid crank: also filter on flags. security_invoker, so RLS applies as the caller.';
comment on view public.samples_real is
  'samples without rows from a transport = sim device. Use this (or join devices on transport <> sim) for any analysis. security_invoker, so RLS applies as the caller.';

-- Read-only for signed-in accounts and the operator; nothing for anon. (A join
-- view is not auto-updatable anyway, so only SELECT is meaningful.)
revoke all on public.crank_events_real, public.samples_real from anon, authenticated;
grant select on public.crank_events_real, public.samples_real to authenticated, service_role;
