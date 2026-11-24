-- What firmware 0.47.0's Status bytes 4-23 report (OPEN_WORK E45 F2). NOT APPLIED by the branch that adds it.
--
-- !! THE APP IS SAFE EITHER WAY. sync.ts probes for device_calibration.temp_trim_c once per sync
-- (visibilitySchemaPresent) and sends these columns only after it has seen it; until then every payload is exactly
-- what JS build 80 sends. The first sync that finds the column resends the calibration snapshots once, with the trim.
--
-- device_calibration.temp_trim_c: the board's `cal temp` trim (NVS key "toff", |x| <= 10 C), degC ADDED to the
-- P3T1755 reading before ANY consumer sees it - every temperature the board reports already includes it. Board
-- 1c8f5733cfae carries about -7 C since 2026-11-08 18:36Z (a 23.19 -> 16.06 C step in 27 s, no reboot) while
-- 1c8f5733ce4a and 1c8f5733ce6a carry none, and until 0.47.0 nothing reported it. Read from Status beside the
-- Config each snapshot records. NULL = not reported (firmware before 0.47.0); 0 = reported, no trim.
--
-- devices.largest_free_block / devices.min_free_heap: heap_caps_get_largest_free_block and the free-heap low-water
-- mark from the latest Status read, beside free_heap, so fragmentation (free minus largest block) and the in-boot
-- decline (E44: ~730 B/day on ce4a, ~1.5 KB/day on cfae) are observable. The per-connect series is in
-- link_events.reason ("block=... minheap=..."), which needs no column.

alter table public.device_calibration add column if not exists temp_trim_c double precision;
alter table public.devices add column if not exists largest_free_block bigint;
alter table public.devices add column if not exists min_free_heap bigint;

comment on column public.device_calibration.temp_trim_c is
  'The board''s `cal temp` trim in degC, ADDED to its sensor before any reported temperature (firmware 0.47.0+ Status byte 5, 0.1 C). NULL = not reported (older firmware); 0 = no trim.';
comment on column public.devices.largest_free_block is
  'heap_caps_get_largest_free_block(MALLOC_CAP_8BIT) at the latest Status read (firmware 0.47.0+ Status bytes 8-11). free_heap minus this is fragmentation. NULL = not reported.';
comment on column public.devices.min_free_heap is
  'esp_get_minimum_free_heap_size() since boot at the latest Status read (firmware 0.47.0+ Status bytes 12-15). NULL = not reported.';

-- !! THE TWO NEW devices COLUMNS ARE OBSERVATIONS, SO THE STALE-PHONE GUARD KEEPS THEM TOO. guard_stale_device_update
-- (20261002050000) keeps a row's observations when a push carries an older last_seen_at; without these two lines a
-- phone that last saw the board days ago could overwrite today's heap figures. The body is 20261002050000's verbatim
-- plus largest_free_block and min_free_heap (stalePushGuards.test.ts reads the LAST definition of the function).
create or replace function public.guard_stale_device_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.last_seen_at is not null
     and (new.last_seen_at is null or new.last_seen_at < old.last_seen_at) then
    new.firmware           := old.firmware;
    new.hardware           := old.hardware;
    new.last_seen_at       := old.last_seen_at;
    new.clock_epoch_s      := old.clock_epoch_s;
    new.clock_uptime_ms    := old.clock_uptime_ms;
    new.free_heap          := old.free_heap;
    new.last_error_code    := old.last_error_code;
    -- the build of the phone that made those observations, kept with them
    new.js_build           := old.js_build;
    -- firmware 0.47.0 Status bytes 8-15 (this migration)
    new.largest_free_block := old.largest_free_block;
    new.min_free_heap      := old.min_free_heap;
  end if;
  return new;
end
$$;

comment on function public.guard_stale_device_update() is
  'BEFORE UPDATE on devices: a push whose last_seen_at is older than the row''s keeps the row''s observations (firmware, hardware, last_seen_at, clock, free_heap, last_error_code, js_build, largest_free_block, min_free_heap). 20261002050000, extended 20261120120000.';
