-- ONE-OFF, NOT A MIGRATION. NOT RUN. For Chris to run once, by hand (OPEN_WORK E45, A1 review).
--
-- Marks the bench / chamber board 1c8f5733ce6a (vehicle "Bat test") as on the bench with an OPEN BENCH annotation,
-- from 1794937526 = 2026-11-17 17:45:26Z, the "Bat test" battery's installed_at - so it covers the 11-17 chamber
-- runs (~18:00-20:22Z), which the vehicle's created_at (11-18 00:07:54Z) would miss (R-FINAL). From app build E45 on, an open BENCH annotation
-- is what keeps a board from getting a trip-start geofence or a route session (routeAttribution.routeEligibility):
-- a bench supply at 14 V reads as a running engine, and its crank counter carries starts from its weeks on the
-- Camry. It changes no measurement: BENCH excludes the board's own rows from every algorithm while it lasts
-- (DQ_POLICY), which is right for a board on a supply. Close it (set to_s) when the board goes back on a car.
--
-- GUARDED: inserts nothing unless 1c8f5733ce6a is still on the "Bat test" vehicle and that vehicle's current battery
-- is the one installed at 1794937526, and nothing if an open BENCH
-- annotation for it already exists. Never updates or deletes a row. Idempotent (ON CONFLICT DO NOTHING).
-- Runs as the table owner (SQL editor); the owner_id is the board's own.

insert into public.data_annotations
  (owner_id, id, device_id, kind, from_s, to_s, source, detector, detector_version, params, note,
   retracted_at, created_at, updated_at)
select d.owner_id,
       '1c8f5733ce6a:BENCH:1794937526',
       '1c8f5733ce6a', 'BENCH', 1794937526, null, 'owner', null, null, null,
       'Bench/chamber board on the "Bat test" vehicle: a supply, not a car. Open until it goes back on a car. (E45)',
       null,
       extract(epoch from now())::bigint, extract(epoch from now())::bigint
  from public.devices d
  join public.vehicles v on v.id = d.vehicle_id and v.owner_id = d.owner_id
 where d.device_id = '1c8f5733ce6a'
   and v.name = 'Bat test'
   and v.created_at = 1794960474
   and exists (select 1 from public.batteries b
                where b.vehicle_id = v.id and b.owner_id = d.owner_id
                  and b.installed_at = 1794937526 and b.removed_at is null)
   and not exists (select 1 from public.data_annotations a
                    where a.device_id = '1c8f5733ce6a' and a.kind = 'BENCH'
                      and a.retracted_at is null and a.to_s is null)
on conflict (owner_id, id) do nothing;

-- Check: exactly one open BENCH row for the board.
select id, from_s, to_s, source, note from public.data_annotations
 where device_id = '1c8f5733ce6a' and kind = 'BENCH' and retracted_at is null;
