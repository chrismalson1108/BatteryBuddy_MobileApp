-- Every time the phone's Bluetooth link to a monitor came up or went down.
--
-- !! THIS TABLE EXISTS BECAUSE WE WERE BLIND TO THE ONE THING A USER REPORTED.
-- Luke, 2026-09-29: "it also keeps disconnecting from bt". The app had recorded
-- link events locally since schema v12 and pushed them NOWHERE, so the only
-- copy of the evidence was on the handset of the person complaining. The
-- disconnects turned out to be the BOARD RESETTING - estimator_state.reboots
-- went 15 -> 19 -> 21 inside five and a half minutes - which we found from a
-- reboot counter that happened to be synced for another reason entirely.
--
-- !! AND cloudSchemaDrift.test.ts PASSED THE WHOLE TIME. It asserts that every
-- column the app PUSHES exists in a migration, so a local table that is never
-- pushed satisfies it vacuously. The test now also asserts the other direction:
-- a table in the local schema is pushed, or is excused by name with a reason.
--
-- !! reason IS DIAGNOSTIC TEXT, NOT A CLASSIFIER. It carries whatever the BLE
-- stack said, which differs between iOS versions and between ble-plx releases.
-- Nothing branches on it; it is read by a human looking at one bad drive.

create table if not exists public.link_events (
  owner_id  uuid   not null references auth.users(id) on delete cascade,
  device_id text   not null,
  epoch_s   bigint not null,
  event     text   not null check (event in ('up', 'down')),
  reason    text,
  primary key (owner_id, device_id, epoch_s, event)
);

comment on table public.link_events is
  'BLE link up/down transitions recorded by the phone, so a reported disconnect can be told apart from a board reset without the user''s handset in the room.';

alter table public.link_events enable row level security;

drop policy if exists link_events_own on public.link_events;
create policy link_events_own on public.link_events
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create index if not exists idx_link_events_device
  on public.link_events (owner_id, device_id, epoch_s desc);
