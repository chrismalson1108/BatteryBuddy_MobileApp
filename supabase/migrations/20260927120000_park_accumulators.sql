-- What the car draws while it is switched off.
--
-- ⚠️ THE SYNC PUSHES estimator_state AS A WHOLE-ROW SPREAD
-- (`rows.map((r) => ({ ...r, owner_id }))` in src/lib/sync.ts), so the moment
-- the app starts recording these columns locally, every estimator push carries
-- them. Without this migration PostgREST rejects the unknown column and the
-- ENTIRE estimator sync fails - not just the new fields. Push this before
-- shipping the app build that reads firmware 0.21.0.
--
-- ⚠️ THESE CANNOT BE DERIVED FROM `samples` LATER. That series quantises
-- current at 0.1 A, so the whole interesting range - a healthy 25 mA, a
-- suspicious 100 mA, a bad 300 mA - lives inside its first three counts, and
-- every resting sample recorded on 2026-09-27 read exactly 0.00 A. The board
-- integrates in double at loop rate and this is the only place the number
-- survives.
--
-- ⚠️ TWO PAIRS, AND THE SECOND IS THE DIAGNOSIS. park_as is everything taken
-- out since the engine stopped, which is what state of charge needs.
-- park_rest_as counts only genuinely quiescent passes, which is where a
-- parasitic fault shows up - so somebody sitting with the radio on does not
-- read as a fault, and a real fault is not buried inside a large legitimate
-- draw. One column cannot tell those apart.

alter table public.estimator_state add column if not exists park_as            double precision;
alter table public.estimator_state add column if not exists park_seconds       bigint;
alter table public.estimator_state add column if not exists park_rest_as       double precision;
alter table public.estimator_state add column if not exists park_rest_seconds  bigint;
alter table public.estimator_state add column if not exists park_open          boolean;

comment on column public.estimator_state.park_as is
  'Amp-seconds out since the engine stopped, negative. Null before firmware 0.21.0.';
comment on column public.estimator_state.park_rest_as is
  'Amp-seconds out during genuinely quiescent passes only, negative. The parasitic-draw figure.';
