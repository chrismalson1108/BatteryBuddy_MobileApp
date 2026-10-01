-- The app's own failures, mirrored so they can be read without the phone.
--
-- !! BEFORE JS BUILD 40 THE APP RECORDED ALMOST NONE OF ITS OWN FAILURES. A
-- board sync that failed, a cloud upload that was refused, a firmware update
-- that failed or reverted, a telemetry frame that would not decode and every
-- JS exception lived in memory or nowhere, so "it stopped syncing yesterday"
-- could not be answered once the app had restarted (firmware repo
-- docs/LINK_RISK_REGISTER.md, Part 6 C4). The phone now writes them to its
-- local app_events table (src/lib/eventLog.ts), shows them under
-- Settings -> Problems & events beside link_events, and pushes them here
-- (sync.ts pushAppEvents) past a watermark, idempotently on (owner_id, id).
--
-- Additive: a new table, nothing existing is read or rewritten. JS build 39
-- and older never send it. Applied BEFORE build 40 is published, or every
-- push of this table is refused and retried until it lands (nothing is lost:
-- the rows wait on the phone).
--
-- category is free text on purpose (board / connection / sync / cloud /
-- firmware / app today): a CHECK would turn a category added by a later
-- build into a refused push that blocks the whole group. severity is a
-- closed set and is checked.

create table if not exists public.app_events (
  owner_id  uuid    not null references auth.users(id) on delete cascade,
  id        text    not null,
  epoch_ms  bigint  not null,
  category  text    not null,
  severity  text    not null check (severity in ('error', 'warning', 'info')),
  code      text    not null,
  message   text    not null,
  detail    text,
  device_id text,
  js_build  integer,
  firmware  text,
  primary key (owner_id, id)
);

comment on table public.app_events is
  'Failures and notable events the PHONE recorded (sync, cloud upload, firmware update, connection, JS exceptions), from JS build 40. Board restarts and link drops are in link_events. Owner-scoped.';
comment on column public.app_events.code is
  'Stable machine code, e.g. sync.failed, cloud.push_failed, ota.reverted, js.exception.';
comment on column public.app_events.detail is
  'Free text: the error message, stack, or what was in flight. A row that stands for repeats says so on its first line (the app writes one row per code and board per minute).';
comment on column public.app_events.js_build is
  'JS_BUILD (src/version.ts) of the app that recorded the event.';
comment on column public.app_events.firmware is
  'Firmware version the connected board last reported when the event was recorded; NULL when none was connected.';

alter table public.app_events enable row level security;

drop policy if exists app_events_own on public.app_events;
create policy app_events_own on public.app_events
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create index if not exists idx_app_events_time
  on public.app_events (owner_id, epoch_ms desc);
