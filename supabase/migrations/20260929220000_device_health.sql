-- What the board reported about itself at each sync.
--
-- !! THE BOARD HAS BEEN TELLING US AND NOBODY WROTE IT DOWN. The Status
-- characteristic carries millis() at byte 30 and esp_get_free_heap_size() at
-- byte 34, refreshed on EVERY telemetry push, and the app's decodeStatus has
-- always returned both. The only reader was the diagnostics screen, which
-- shows them while you stand in front of the car and stores nothing.
--
-- So when Luke's board disconnects mid-transfer -- reported 2026-09-29, in
-- both directions: downloading history AND uploading firmware -- we cannot
-- tell a REBOOT from a DROPPED LINK. Those are different faults with
-- different fixes, and without this every hypothesis stays unfalsifiable.
--
-- !! UPTIME GOING BACKWARDS BETWEEN TWO SYNCS IS A REBOOT, and nothing else
-- is. That single comparison is the whole point of this migration. Free heap
-- falling across one transfer is the other candidate, and it distinguishes a
-- leak from a power fault without a serial console in the car.
--
-- !! AND clock_uptime_ms WAS WRITTEN AS THE LITERAL 0. It has existed since
-- 20260925130000 so past cranks could be dated after the fact, and
-- resolveEpoch() does exactly that -- against a zero, which makes every
-- resolution wrong by the board's entire uptime. That is fixed in the same
-- change that adds these columns.

alter table public.devices add column if not exists free_heap bigint;
alter table public.devices add column if not exists last_error_code integer;

comment on column public.devices.free_heap is
  'esp_get_free_heap_size() as of the last sync. A fall across one transfer is a leak; a board that reboots instead shows it in clock_uptime_ms.';
comment on column public.devices.last_error_code is
  'The board''s lastErrorCode from the Status frame at the last sync.';
