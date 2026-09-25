-- Archive replaces delete, and no measurement is ever destroyed by a user.
--
-- ⚠️ REMOVING A VEHICLE USED TO ISSUE SEVEN `DELETE FROM` STATEMENTS on the
-- phone - waveforms, crank_events, samples, sample_rollups, soc_state,
-- ocv_readings, devices - and then the battery and the vehicle. On a project
-- whose entire purpose is validating a state-of-health algorithm against
-- recorded measurements, that was the most destructive action in the product,
-- and it was behind a red button labelled "Delete".
--
-- The crank waveforms are the part that makes it unrecoverable: the device ring
-- holds twelve and overwrites the rest, so a trace deleted here is gone from
-- the phone, the mirror and the hardware at once.
--
-- ⚠️ ONE COLUMN, ON THE VEHICLE, AND NOTHING ON THE MEASUREMENTS. Every crank,
-- waveform, sample and resting voltage is keyed by device_id, so they outlive
-- the vehicle, the battery and the pairing - re-pair the same monitor a year
-- later and its record is intact. Flagging each child row instead would mean
-- seven writes that can each half-fail, plus a filter on every hot read, to
-- express something that is a property of the vehicle.
--
-- deleted_at stays and keeps its own meaning: a tombstone the phone pushes so
-- a deletion is not resurrected by the next pull. archived_at is the user's
-- filing action. They are not the same event and must not share a column.

alter table public.vehicles
  add column if not exists archived_at bigint;

comment on column public.vehicles.archived_at is
  'Set when the owner archives the vehicle. Its measurements are NEVER deleted - they are keyed by device_id and outlive the vehicle, the battery and the pairing.';

create index if not exists idx_vehicles_archived
  on public.vehicles(owner_id, archived_at);
