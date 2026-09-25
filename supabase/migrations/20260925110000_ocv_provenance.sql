-- How each resting voltage was arrived at, and from what.
--
-- ⚠️ THE METHOD IS PART OF THE MEASUREMENT. The CDR gets an OCV two ways: a fit
-- through three 20-minute averages at 65 minutes, and a direct reading once the
-- battery has rested 12 hours. They are different claims with different errors
-- - the CDR measured the fit at 0.3% against the 12-hour truth - and a column
-- holding only the volts makes them indistinguishable afterwards.
--
-- ⚠️ THE EXTRAPOLATION IS KEPT EVEN AFTER THE TRUTH ARRIVES. When one rest runs
-- past 12 hours the row carries both, which is what turns that 0.3% from a
-- figure on a slide into something measurable on this battery, with this board,
-- at this temperature.

alter table public.estimator_state
  add column if not exists ocv_method       smallint,
  add column if not exists ocv_v0           double precision,
  add column if not exists ocv_v1           double precision,
  add column if not exists ocv_v2           double precision,
  add column if not exists ocv_extrapolated double precision;

comment on column public.estimator_state.ocv_method is
  '0 none (under 65 min), 1 extrapolated from V0/V1/V2 at 65 min, 2 measured directly after a 12-hour rest. Mirrors ocvw::Method in the firmware - wire values, never renumber.';
comment on column public.estimator_state.ocv_extrapolated is
  'The 65-minute fit, retained even once a 12-hour reading supersedes it, so prediction and truth sit on the same row.';
