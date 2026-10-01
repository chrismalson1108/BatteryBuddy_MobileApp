-- Why the board came back, recorded on the 'up' that saw it come back.
--
-- !! A DROPPED LINK AND A RESET LOOK IDENTICAL FROM THE PHONE. Both are a 'down'
-- followed by an 'up'. Firmware 0.26.0 put esp_reset_reason() in STATUS byte
-- 28, and the app has always decoded it (decodeStatus -> lastErrorCode), but it
-- was cached on the device row and overwritten at the next sync - so a run of
-- TASK_WDT resets read afterwards as one value, and the history that tells a
-- watchdog from a brownout from a link drop was gone.
--
-- From JS build 38 the app writes the reset cause and the board's millis() onto
-- each 'up' row. An 'up' with uptime_ms of a few seconds is a board that just
-- rebooted; one with uptime_ms of hours is the radio, not the board.
--
-- !! NULLABLE, AND NULL IS NOT "NO RESET". Firmware before 0.26.0 writes 0 at
-- byte 28, which is also ESP_RST_UNKNOWN; the app stores both as NULL, meaning
-- "not reported". 1 (POWERON) is the normal cause after the car's battery was
-- connected, not a fault.
--
-- DEPLOY ORDER: apply before installing build 38. The app sends these keys only
-- when they are non-null, but uptime_ms is non-null on every 'up' whose STATUS
-- read succeeded, on any firmware - so against today's schema most new 'up' rows
-- would be refused. link_events is pushed in its own try, so they stay on the
-- phone and go up after this is applied; nothing is lost, only delayed.

alter table public.link_events add column if not exists reset_reason integer;
alter table public.link_events add column if not exists uptime_ms bigint;

comment on column public.link_events.reset_reason is
  'esp_reset_reason() as the board reported it in STATUS byte 28 when this up was recorded (firmware >= 0.26.0). NULL = not reported (older firmware sends 0, which is also ESP_RST_UNKNOWN). 1 POWERON is normal; 4 PANIC, 5 INT_WDT, 6 TASK_WDT, 7 WDT, 9 BROWNOUT are faults. Only meaningful on event = up.';
comment on column public.link_events.uptime_ms is
  'millis() of the board, from STATUS at this up. Small (under about 120000) means the board had just booted, so the preceding down was a reset rather than a radio drop. bigint because millis() is unsigned 32-bit.';

comment on column public.devices.last_error_code is
  'esp_reset_reason() from STATUS byte 28 (firmware >= 0.26.0) as of the last sync; 0 or NULL = not reported. 1 POWERON is normal. The per-reconnect history is link_events.reset_reason.';
