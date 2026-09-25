-- The raw inputs behind every estimate, mirrored like any other measurement.
--
-- ⚠️ EVERYTHING MIRRORED UNTIL NOW WAS A CONCLUSION. soc_state holds a state of
-- charge; crank_events holds a resistance. Neither carries the accumulators it
-- came from, so no later version of the maths could be run over recorded
-- history: a change to the temperature curve or the efficiency model applies
-- going forward only, and two methods can never be compared on the same real
-- data. On a project whose deliverable IS the algorithm, that is backwards.
--
-- ⚠️ A TIME SERIES, NOT A CURRENT-VALUE ROW. soc_state is one row per device,
-- overwritten - right for "where is it now", useless for "what did it learn,
-- and when". One row per read lets the gain table be watched converging, and
-- makes a reboot visible as the trip counter resetting.

create table if not exists public.estimator_state (
  owner_id          uuid not null references auth.users(id) on delete cascade,
  device_id         text not null,
  -- When the PHONE read it. The device has no reliable clock of its own until
  -- a sync has happened, which is the same moment this row is written.
  read_at           bigint not null,

  anchored          boolean not null default false,
  -- Amp-seconds. POSITIVE into the battery, negative out. Not divided by
  -- anything: the capacity is on the row so the percentage can be re-derived.
  trip_chg_as       double precision,
  trip_dsg_as       double precision,

  -- The learned coulombic-efficiency table, as JSON arrays of four. Not
  -- sixteen columns: they are read and written as a set, never queried
  -- individually, and the band count belongs to the firmware's model rather
  -- than to this schema.
  gains_chg         text,
  gains_dsg         text,

  -- The rested voltage the last anchor came from, and the conditions of it.
  -- Without the temperature and the rest duration, a rested voltage cannot be
  -- turned back into a state of charge by anyone later.
  last_ocv_volts    double precision,
  last_ocv_temp_c   double precision,
  last_ocv_epoch    bigint,
  last_ocv_rested_s bigint,

  state_saved_at    bigint,
  -- A jump here means the board lost power between two reads, which is the
  -- context for a coulomb count that appears to have gone backwards.
  reboots           bigint,
  rated_cca         double precision,

  primary key (owner_id, device_id, read_at)
);

comment on table public.estimator_state is
  'Time series of the RAW accumulators behind the device estimates - amp-seconds, learned gains, and the rested voltage each anchor used. Exists so algorithms can be re-run over recorded history rather than only applied going forward.';

alter table public.estimator_state enable row level security;

drop policy if exists estimator_state_own on public.estimator_state;
create policy estimator_state_own on public.estimator_state
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create index if not exists idx_estimator_state_device
  on public.estimator_state (owner_id, device_id, read_at desc);
