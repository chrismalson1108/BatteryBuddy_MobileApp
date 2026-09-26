-- Retiring a monitor without disowning what it measured.
--
-- !! THE RETIRED BOARD KEEPS ITS vehicle_id, and that is the point of a flag
-- rather than unpairing. Clearing vehicle_id would orphan every crank that
-- board ever took from the car it took them on: the vehicle-scoped export
-- walks devices BY vehicle_id, so the old measurements would quietly stop
-- appearing in the archive for that vehicle.
--
-- !! AND THE HEALTH FIGURE STAYS SCOPED TO THE LIVE BOARD. Measurements from
-- two instruments are not interchangeable — every reading before firmware
-- 0.14.0 is 2.00 % high, which is 250 mV at 12.6 V and a quarter of the
-- state-of-charge range. Averaging across a swap draws one line through two
-- different rulers and shows a battery that changed when only the board did.

alter table public.devices add column if not exists replaced_at bigint;

comment on column public.devices.replaced_at is
  'Set when this board was swapped out for another on the same vehicle. It keeps its vehicle_id so its measurements stay with that vehicle; it is simply no longer the live monitor.';

-- The live-monitor lookup is "this vehicle, not retired", which is the hot path
-- on every fleet refresh.
create index if not exists idx_devices_vehicle_live
  on public.devices (owner_id, vehicle_id) where replaced_at is null;
