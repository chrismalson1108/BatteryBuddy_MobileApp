-- A stale phone must not roll back newer data (OPEN_WORK Y.6).
--
-- !! WHY. vehicles, batteries, devices and alerts are pushed WHOLE on every sync
-- (src/lib/sync.ts: pushDevices, and the vehicles / batteries / alerts
-- upserts), and Postgres took whichever phone wrote last. The PULL side already
-- refuses older data - devices by last_seen_at (remoteDeviceIsFresher),
-- vehicles and batteries by updated_at, alerts by never un-acknowledging
-- (src/db/alertSql.ts SQL_UPSERT_CLOUD) - so phones heal themselves on their
-- next sync, but until then the cloud is wrong for everyone reading it. Two
-- phones share one account here, so that is the normal case, not an edge.
-- Hit for real on 2026-10-02 ~05:18 UTC: a copy three hours old put both boards
-- back to firmware 0.29.1 with old last_seen/free_heap (restored by hand).
--
-- These are the pull's own rules, applied where every writer has to pass.
-- BEFORE UPDATE only: an INSERT has nothing older to protect, and PostgREST's
-- upsert takes the UPDATE path whenever the row exists. Nothing here raises -
-- a stale write is merged or ignored, never refused, so no phone's sync fails
-- because another phone got there first.

-- 1. devices: the observations of a board belong to whichever phone saw it
--    LAST. The pairing decisions (vehicle_id, label, transport, replaced_at)
--    still pass through, as the pull treats them: decisions, not readings.
create or replace function public.guard_stale_device_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.last_seen_at is not null
     and (new.last_seen_at is null or new.last_seen_at < old.last_seen_at) then
    new.firmware        := old.firmware;
    new.hardware        := old.hardware;
    new.last_seen_at    := old.last_seen_at;
    new.clock_epoch_s   := old.clock_epoch_s;
    new.clock_uptime_ms := old.clock_uptime_ms;
    new.free_heap       := old.free_heap;
    new.last_error_code := old.last_error_code;
    -- the build of the phone that made those observations, kept with them
    new.js_build        := old.js_build;
  end if;
  return new;
end
$$;

comment on function public.guard_stale_device_update() is
  'BEFORE UPDATE on devices: a push whose last_seen_at is older than the row''s keeps the row''s observations (firmware, hardware, last_seen_at, clock, free_heap, last_error_code, js_build). 20261002050000.';

-- 2. vehicles and batteries: every edit, archive and unarchive bumps
--    updated_at (src/db/index.ts), so an older updated_at is an older copy.
--    Equal passes: the same row pushed again.
create or replace function public.guard_stale_row_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.updated_at < old.updated_at then
    return old;
  end if;
  return new;
end
$$;

comment on function public.guard_stale_row_update() is
  'BEFORE UPDATE on vehicles and batteries: a push with an older updated_at leaves the row as it is. 20261002050000.';

-- 3. alerts: once acknowledged or resolved, never undone by a push - the
--    earliest stamp wins; a snooze only lengthens; notified_at is set once.
--    The same merge the phone applies to the cloud copy (SQL_UPSERT_CLOUD).
--    least()/greatest() ignore NULLs, so a NULL from a stale phone never wins.
create or replace function public.guard_alert_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.acknowledged_at := least(old.acknowledged_at, new.acknowledged_at);
  new.resolved_at     := least(old.resolved_at, new.resolved_at);
  new.snoozed_until   := greatest(old.snoozed_until, new.snoozed_until);
  new.notified_at     := coalesce(old.notified_at, new.notified_at);
  return new;
end
$$;

comment on function public.guard_alert_update() is
  'BEFORE UPDATE on alerts: acknowledged_at / resolved_at keep the earliest stamp and are never cleared, snoozed_until keeps the latest, notified_at is set once. 20261002050000.';

drop trigger if exists trg_guard_stale_device on public.devices;
create trigger trg_guard_stale_device
  before update on public.devices
  for each row execute function public.guard_stale_device_update();

drop trigger if exists trg_guard_stale_vehicle on public.vehicles;
create trigger trg_guard_stale_vehicle
  before update on public.vehicles
  for each row execute function public.guard_stale_row_update();

drop trigger if exists trg_guard_stale_battery on public.batteries;
create trigger trg_guard_stale_battery
  before update on public.batteries
  for each row execute function public.guard_stale_row_update();

drop trigger if exists trg_guard_alert on public.alerts;
create trigger trg_guard_alert
  before update on public.alerts
  for each row execute function public.guard_alert_update();
