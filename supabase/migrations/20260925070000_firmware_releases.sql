-- The firmware update channel: a push to main publishes, the app notices.
--
-- Chris asked for it directly: "when we push it to master, does the mobile app
-- recognize that we have a new update available?" It could not, because
-- nothing anywhere recorded what the newest firmware IS. The app knew the
-- version of the board in front of it and had nothing to compare it against,
-- so "up to date" was an assumption rather than an answer.
--
-- ⚠️ THIS TABLE IS THE COMPARISON, NOT THE DELIVERY. It says what the newest
-- build is and where its bytes are. Getting those bytes onto the ESP32 is the
-- BLE OTA transport, which is separate and can fail on its own; keeping the
-- two apart means the app can tell a user an update EXISTS even when it cannot
-- currently install it, which is the honest thing to show someone standing in
-- a car park with a weak connection.
--
-- ⚠️ version_code IS WHAT ORDERS RELEASES, NOT version. Text sorts "0.10.0"
-- before "0.9.0", which would offer a DOWNGRADE as an update and - because
-- every path here fails toward "install it" - would do so silently. The code
-- is the same packing fwver::packed() uses on the device
-- (major<<16 | minor<<8 | patch), so the app compares a single integer against
-- a single integer and the two sides cannot disagree about what is newer.

create table if not exists public.firmware_releases (
  id            uuid primary key default gen_random_uuid(),

  version       text        not null,   -- "0.6.0", for humans
  -- major<<16 | minor<<8 | patch. Matches fwver::packed() in src/Version.h.
  version_code  integer     not null,

  git_sha       text        not null,
  built_at      timestamptz not null default now(),

  -- Object path inside the private `firmware` bucket. Downloaded through a
  -- signed URL: the binaries are not secret, but a public bucket is a public
  -- listing, and an anonymous inventory of every build we have ever shipped is
  -- free reconnaissance for no benefit.
  bin_path      text        not null,
  size_bytes    integer     not null check (size_bytes > 0),

  -- ⚠️ NOT DECORATION. The device verifies this before it swaps partitions.
  -- BLE delivers the image in hundreds of chunks over minutes; a truncated or
  -- corrupted transfer that still boots is the failure that bricks a board in
  -- somebody's engine bay, and the length alone does not catch it.
  sha256        text        not null check (sha256 ~ '^[0-9a-f]{64}$'),

  notes         text,

  -- 'beta' is how a build reaches our own two boards without reaching anyone
  -- else's. The app asks for one channel and gets the newest in it.
  channel       text        not null default 'stable'
                  check (channel in ('stable', 'beta')),

  -- Set to roll a bad build back: the app takes the newest release that is NOT
  -- withdrawn. Deleting the row instead would destroy the record of what was
  -- shipped and when, which is the first thing you want when a board misbehaves.
  withdrawn_at  timestamptz,

  published_at  timestamptz not null default now(),

  -- One release per version per channel. This is the guard that makes the
  -- workflow's "did the version increment" check enforceable rather than
  -- advisory: a re-push of the same version fails here even if the check is
  -- bypassed.
  unique (version_code, channel)
);

comment on table public.firmware_releases is
  'Newest available ESP32 firmware per channel. Written only by the release workflow (service_role); readable by any signed-in user so the app can offer an update.';

-- The app's only query: newest live release in a channel.
create index if not exists idx_firmware_releases_channel_code
  on public.firmware_releases (channel, version_code desc)
  where withdrawn_at is null;

alter table public.firmware_releases enable row level security;

-- ⚠️ READ IS FOR EVERY SIGNED-IN USER AND IS NOT OWNER-SCOPED, because a
-- release belongs to no one. Every other table in this schema is scoped by
-- owner_id and copying that here would mean nobody could ever see an update.
drop policy if exists firmware_releases_read on public.firmware_releases;
create policy firmware_releases_read on public.firmware_releases
  for select to authenticated using (true);

-- No insert/update/delete policy at all. The release workflow authenticates as
-- service_role, which bypasses RLS; anything else must not be able to publish
-- firmware. An anon or authenticated write path here would let any account
-- point every board on the platform at an image of their choosing.
revoke insert, update, delete on public.firmware_releases from anon, authenticated;

-- The bucket. Private, 4 MB ceiling - an app partition is 1.5 MB, so this
-- refuses anything that could not possibly be a valid image for this
-- partition table while leaving room for the table to grow.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('firmware', 'firmware', false, 4194304, array['application/octet-stream'])
on conflict (id) do update
  set public             = false,
      file_size_limit    = 4194304,
      allowed_mime_types = array['application/octet-stream'];

-- Signed-in users may READ an object to install it. They may not write one:
-- no insert, update or delete policy exists, so only service_role can publish.
drop policy if exists firmware_read on storage.objects;
create policy firmware_read on storage.objects
  for select to authenticated
  using (bucket_id = 'firmware');
