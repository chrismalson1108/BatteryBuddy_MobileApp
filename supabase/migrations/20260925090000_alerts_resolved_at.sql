-- One alert per ongoing condition, and "Got it" that means it.
--
-- ⚠️ THE MIRROR IS WHERE THE 49 DUPLICATES CAME FROM. upsertCloudAlert merged
-- the snooze as MAX(COALESCE(a,0), COALESCE(b,0)), which for two NULLs is 0 -
-- so every alert that round-tripped through here came back with
-- snoozed_until = 0 instead of NULL. raiseAlert's dedupe asked
-- `snoozed_until IS NULL OR snoozed_until > now`, false for 0, and found
-- nothing to dedupe against; the inbox asked `... <= now`, true for 0, and
-- displayed it. Invisible to one, visible to the other, once every sync.
--
-- resolved_at is the other half: acknowledged_at means "I have seen this" and
-- resolved_at means "this is no longer happening". Conflating them made
-- dismissing a persistent condition re-arm it two minutes later. Only the
-- second may re-arm an alert.

alter table public.alerts
  add column if not exists resolved_at bigint;

comment on column public.alerts.resolved_at is
  'When the CONDITION stopped being true - not when the user dismissed it, which is acknowledged_at. Only this one re-arms the alert.';

-- Repair the corrupted snooze. A snooze cannot legitimately be the epoch.
update public.alerts set snoozed_until = null where snoozed_until = 0;

-- ⚠️ THE MIRROR IS NOT COLLAPSED HERE, DELIBERATELY. The phone's v7 migration
-- does that, and it is the side that knows which row it kept; doing it in both
-- places risks the two choosing different survivors and then fighting over
-- resolved_at on every sync. This migration only repairs the value that was
-- corrupted BY the mirror, and adds the column the phone is about to push.
