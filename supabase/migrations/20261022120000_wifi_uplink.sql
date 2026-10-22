-- The WiFi uplink's cloud half (firmware repo docs/PLAN_WIFI_UPLINK.md section
-- 4; firmware 0.35.0, env `batterybuddy_wifi16`; OPEN_WORK section G).
--
-- A board on a 16 MB module, running the wifi16 build, posts one live snapshot
-- over HTTPS every 15 min parked and every 60 s with the engine running, then
-- switches its radio off. The snapshot is the three BLE frames it already
-- seals (Telemetry, RawState, Status), so the app can show the car's newest
-- reading when no phone is near it.
--
-- !! THE DEVICE WRITES device_live AND NOTHING ELSE, AND ONLY THROUGH THE
-- device-ingest EDGE FUNCTION. It holds no Supabase session and no key: it
-- sends a per-device bearer token, the function hashes it, finds the owner and
-- the device in device_uplink_tokens, and writes as service_role. No client
-- role can read the token table or write device_live. Cranks, waveforms, log
-- rows, OCV and every other table still reach the cloud only through the
-- phone, which stays the transport of record (phase 2, F1 in the plan, is not
-- built). OPEN_WORK section G's requirement - a per-device token minted
-- server-side and revocable, because a service key on a board in a car park is
-- extractable by anyone with the car - is device_uplink_tokens.
--
-- What this file adds:
--   (1) firmware_releases.channel accepts 'stable-wifi16' and 'beta-wifi16';
--   (2) device_uplink_tokens: the sha256 of each board's token, service_role only;
--   (3) device_live: the newest snapshot per (owner, board), owner-readable;
--   (4) two functions, EXECUTE for service_role only:
--       device_live_ingest        - the upsert and its 5 s rate limit, in one statement;
--       rotate_device_uplink_token - revoke the old token and store the new, in one transaction.
--
-- ADDITIVE, except (1), which WIDENS a CHECK: the new set is a superset of the
-- old, so no existing row can fail it.
--
-- Not added to the realtime publication: the app polls device_live (every
-- 30 s while a vehicle screen is focused and has no BLE link), and a snapshot
-- arrives at most once a minute.

-- ---------------------------------------------------------------------------
-- (1) firmware_releases.channel - a channel per flash size
-- ---------------------------------------------------------------------------
-- ⚠️ A SEPARATE CHANNEL, NOT A VARIANT COLUMN, BECAUSE OF THE APPS ALREADY
-- INSTALLED. Every app before this change asks for `channel = 'stable'` (or
-- 'beta') and takes the newest row, with no idea that two flash layouts exist.
-- A wifi16 image filed under 'stable' with a variant column beside it would be
-- offered by those apps to every 4 MB board - a 3 MiB-slot image with a 16 MB
-- partition table, sent to a board with 1.5 MiB slots. On its own channel no
-- old app can ever see it; only an app that knows the board exposes CHR_WIFI
-- with variant 1 asks for 'stable-wifi16'.
--
-- The firmware bucket's 4 MB object limit (20260925070000) still holds a
-- wifi16 image: its slot is 3 MiB (3,145,728 B).
--
-- The constraint is the one Postgres named for the inline column CHECK in
-- 20260925070000_firmware_releases.sql (<table>_<column>_check). The DO block
-- after it fails the migration - and so rolls it back - if any other CHECK
-- on channel survived, rather than leaving the old one silently refusing
-- every wifi16 release.
alter table public.firmware_releases drop constraint if exists firmware_releases_channel_check;
alter table public.firmware_releases add constraint firmware_releases_channel_check
  check (channel in ('stable', 'beta', 'stable-wifi16', 'beta-wifi16')) not valid;
alter table public.firmware_releases validate constraint firmware_releases_channel_check;

do $$
begin
  if (select count(*) from pg_constraint
       where conrelid = 'public.firmware_releases'::regclass
         and contype = 'c'
         and pg_get_constraintdef(oid) like '%channel%') <> 1 then
    raise exception 'firmware_releases: expected exactly one CHECK on channel after widening it';
  end if;
end $$;

comment on column public.firmware_releases.channel is
  'stable | beta: 4 MB boards (firmware env batterybuddy). stable-wifi16 | beta-wifi16: 16 MB boards running the WiFi build (env batterybuddy_wifi16), offered only by an app that has seen the board''s CHR_WIFI with variant 1. Older apps ask for stable/beta only, so they can never offer a wifi16 image to a 4 MB board. 20261022120000.';

-- ---------------------------------------------------------------------------
-- (2) device_uplink_tokens - who a board's bearer token belongs to
-- ---------------------------------------------------------------------------
-- The plaintext token is 32 random bytes as 64 lowercase hex. It exists in
-- three places: the device-uplink-token function's response, the board's NVS,
-- and the Authorization header of each upload (inside TLS). It is stored HERE
-- only as sha256 of that hex text, so a read of this table cannot be replayed
-- as a board.
--
-- Revoked rows are kept, not deleted: revoked_at and last_used_at are the
-- record of when a board stopped being trusted and when it last posted.
create table if not exists public.device_uplink_tokens (
  id           uuid        primary key default gen_random_uuid(),
  owner_id     uuid        not null references auth.users(id) on delete cascade,
  device_id    text        not null check (device_id ~ '^[0-9a-f]{12}$'),
  token_sha256 text        not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz,
  last_used_at timestamptz
);

-- At most one live token per board per owner: minting again revokes the old one
-- (rotate_device_uplink_token), and this makes a second active row impossible
-- even if something else ever inserts.
create unique index if not exists device_uplink_tokens_one_active
  on public.device_uplink_tokens (owner_id, device_id)
  where revoked_at is null;

comment on table public.device_uplink_tokens is
  'Per-board bearer tokens for the WiFi uplink, as sha256 only. Read and written by the device-ingest and device-uplink-token edge functions (service_role); no client role has any privilege on it. 20261022120000.';
comment on column public.device_uplink_tokens.device_id is
  'The board the token was minted for (12 lowercase hex, DeviceInfo deviceId). device-ingest refuses a post whose dev differs (409).';
comment on column public.device_uplink_tokens.token_sha256 is
  'sha256 of the token''s 64-character lowercase hex text, as 64 lowercase hex. The plaintext is never stored.';
comment on column public.device_uplink_tokens.revoked_at is
  'When a newer token for the same (owner_id, device_id) replaced it. NULL = active; a revoked token is refused (401).';
comment on column public.device_uplink_tokens.last_used_at is
  'Server time of the last post this token got accepted (200). NULL = never used.';

alter table public.device_uplink_tokens enable row level security;

-- ⚠️ NO POLICY, AND NO PRIVILEGE, FOR ANY CLIENT ROLE. Row level security with
-- no policy already returns nothing; the revoke removes the table from the API
-- roles entirely (Supabase's default privileges grant ALL on a new table to
-- anon and authenticated). PUBLIC is named first for the reason in
-- 20261001110000_privilege_hygiene.sql.
revoke all on public.device_uplink_tokens from public, anon, authenticated;
grant select, insert, update on public.device_uplink_tokens to service_role;

-- ---------------------------------------------------------------------------
-- (3) device_live - the newest snapshot from each board
-- ---------------------------------------------------------------------------
-- One row per (owner, board), overwritten by each accepted post: the newest
-- snapshot, not a history (a history is F6 in the plan). received_at is the
-- SERVER's clock and is what the app shows as the snapshot's age; the board's
-- own epoch is trusted only when time_synced (a phone set its clock this boot).
--
-- ⚠️ THE FRAMES ARE THE RECORD; THE DECODED COLUMNS ARE A CONVENIENCE. The
-- app decodes telemetry_b64 / raw_state_b64 / status_b64 with the codec.ts it
-- uses over BLE. volts..crank_count are device-ingest's decode of Telemetry,
-- for queries, and are NULL where the board sent its "no reading" sentinel,
-- or when the Telemetry version is one the function does not know.
create table if not exists public.device_live (
  owner_id          uuid        not null references auth.users(id) on delete cascade,
  device_id         text        not null check (device_id ~ '^[0-9a-f]{12}$'),
  received_at       timestamptz not null default now(),
  firmware          text,
  variant           smallint,
  uplink_seq        bigint,
  boots             bigint,
  uptime_ms         bigint,
  device_epoch_s    bigint,
  time_synced       boolean,
  rssi              smallint,
  free_heap         bigint,
  consecutive_fails integer,
  volts             real,
  amps              real,
  temp_c            real,
  soc_pct           real,
  soh_pct           real,
  telemetry_flags   smallint,
  crank_count       integer,
  telemetry_b64     text        not null,
  raw_state_b64     text        not null,
  status_b64        text        not null,
  primary key (owner_id, device_id)
);

comment on table public.device_live is
  'The newest WiFi uplink snapshot per board (firmware wifi16 builds only). Written only by the device-ingest edge function (service_role), at most once per 5 s per board; the owner may read it. The frames are the record, the decoded columns a convenience. 20261022120000.';
comment on column public.device_live.received_at is
  'SERVER time the snapshot was accepted. The snapshot''s age is now() - received_at; nothing about it is live beyond that.';
comment on column public.device_live.firmware is
  'The board''s firmware version, "major.minor.patch" (uplink fw).';
comment on column public.device_live.variant is
  'Firmware build variant (uplink var): 1 = wifi16.';
comment on column public.device_live.uplink_seq is
  'Uploads that reached the server this boot, including this one (uplink seq). (boots, uplink_seq) orders snapshots across resets.';
comment on column public.device_live.boots is
  'The board''s reboot counter (RawState reboots; uplink boots).';
comment on column public.device_live.uptime_ms is
  'millis() when the snapshot was taken (uplink up), u32: wraps after 49.7 days.';
comment on column public.device_live.device_epoch_s is
  'The board''s own epoch seconds (uplink ep). Meaningful only when time_synced; the board has no battery-backed clock.';
comment on column public.device_live.time_synced is
  'A phone set the board''s clock this boot (uplink sync, TF_TIME_SYNCED''s meaning). FALSE = device_epoch_s is a floor, not a time.';
comment on column public.device_live.rssi is
  'dBm of the WiFi association that carried this snapshot (uplink rssi). NULL = the board did not know (it sends 0).';
comment on column public.device_live.free_heap is
  'esp_get_free_heap_size() when the upload attempt started (uplink heap), u32.';
comment on column public.device_live.consecutive_fails is
  'Failed upload attempts immediately before this one (uplink fails).';
comment on column public.device_live.volts is
  'Telemetry volts. NULL = the board reported no reading (INT32_MIN), or an unknown Telemetry version.';
comment on column public.device_live.amps is
  'Telemetry amps, positive = into the battery. NULL = no reading (INT32_MIN), or an unknown Telemetry version. Carries the current channel''s zero uncertainty (CLAUDE.md).';
comment on column public.device_live.temp_c is
  'Telemetry temperature, degC. NULL = no sensor, a stuck sensor withheld, or an unknown Telemetry version (INT16_MIN on the wire).';
comment on column public.device_live.soc_pct is
  'Telemetry state of charge, percent. NULL unless the frame''s SOC_VALID flag (0x10) is set.';
comment on column public.device_live.soh_pct is
  'Telemetry state of health, percent. NULL unless the frame''s SOH_VALID flag (0x20) is set.';
comment on column public.device_live.telemetry_flags is
  'Telemetry byte 1 (contract.ts TFlag): ENGINE_RUNNING 0x01, AT_REST 0x02, CHARGING 0x04, CRANK_IN_PROGRESS 0x08, SOC_VALID 0x10, SOH_VALID 0x20, TIME_SYNCED 0x40, CONFIG_VALID 0x80.';
comment on column public.device_live.crank_count is
  'Telemetry crank count (u16).';
comment on column public.device_live.telemetry_b64 is
  'The 28-byte Telemetry frame exactly as sealed for BLE, CRC included, base64. Decode with codec.ts decodeTelemetry.';
comment on column public.device_live.raw_state_b64 is
  'The 124-byte RawState frame exactly as sealed for BLE, CRC included, base64. Decode with codec.ts decodeRawState.';
comment on column public.device_live.status_b64 is
  'The 40-byte Status frame exactly as sealed for BLE, CRC included, base64. Decode with codec.ts decodeStatus.';

alter table public.device_live enable row level security;

-- The owner reads their boards' rows. Owner-only, deliberately not
-- can_read_vehicle: fleet sharing is an unbuilt product decision (OPEN_WORK
-- item 4), and a live reading of a car someone else owns is not something to
-- extend by default.
drop policy if exists device_live_select on public.device_live;
create policy device_live_select on public.device_live
  for select to authenticated
  using (owner_id = auth.uid());

-- ⚠️ NO WRITE POLICY AND NO WRITE PRIVILEGE. If a phone could write this table,
-- any signed-in account could fake a "live" reading for its own car with a
-- received_at of its choosing; the snapshot is only worth showing because the
-- board's token, through device-ingest, is the only writer.
revoke all on public.device_live from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.device_live from authenticated;
grant select on public.device_live to authenticated;
grant select, insert, update, delete on public.device_live to service_role;

-- ---------------------------------------------------------------------------
-- (4a) device_live_ingest - the write and the 5 s rate limit, as one statement
-- ---------------------------------------------------------------------------
-- ⚠️ WHY A FUNCTION AND NOT A PostgREST UPSERT. The rate limit has to be the
-- write's own condition: a select-then-upsert lets two posts that race both
-- see an old row and both write. `on conflict ... do update ... where` decides
-- under the row lock, and PostgREST's upsert cannot express that WHERE.
-- Returns true when the row was inserted or updated, false when the board's
-- row was written less than 5 s ago (device-ingest answers 429).
--
-- SECURITY INVOKER with EXECUTE for service_role only: it needs nothing the
-- caller lacks, and a client role calling it would hit device_live's revoked
-- write privileges anyway. search_path is pinned, as for every function here.
create or replace function public.device_live_ingest(
  p_owner_id          uuid,
  p_device_id         text,
  p_firmware          text,
  p_variant           smallint,
  p_uplink_seq        bigint,
  p_boots             bigint,
  p_uptime_ms         bigint,
  p_device_epoch_s    bigint,
  p_time_synced       boolean,
  p_rssi              smallint,
  p_free_heap         bigint,
  p_consecutive_fails integer,
  p_volts             real,
  p_amps              real,
  p_temp_c            real,
  p_soc_pct           real,
  p_soh_pct           real,
  p_telemetry_flags   smallint,
  p_crank_count       integer,
  p_telemetry_b64     text,
  p_raw_state_b64     text,
  p_status_b64        text)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  written boolean;
begin
  insert into public.device_live as d (
    owner_id, device_id, received_at, firmware, variant, uplink_seq, boots, uptime_ms,
    device_epoch_s, time_synced, rssi, free_heap, consecutive_fails, volts, amps, temp_c,
    soc_pct, soh_pct, telemetry_flags, crank_count, telemetry_b64, raw_state_b64, status_b64)
  values (
    p_owner_id, p_device_id, now(), p_firmware, p_variant, p_uplink_seq, p_boots, p_uptime_ms,
    p_device_epoch_s, p_time_synced, p_rssi, p_free_heap, p_consecutive_fails, p_volts, p_amps, p_temp_c,
    p_soc_pct, p_soh_pct, p_telemetry_flags, p_crank_count, p_telemetry_b64, p_raw_state_b64, p_status_b64)
  on conflict (owner_id, device_id) do update set
    received_at       = excluded.received_at,
    firmware          = excluded.firmware,
    variant           = excluded.variant,
    uplink_seq        = excluded.uplink_seq,
    boots             = excluded.boots,
    uptime_ms         = excluded.uptime_ms,
    device_epoch_s    = excluded.device_epoch_s,
    time_synced       = excluded.time_synced,
    rssi              = excluded.rssi,
    free_heap         = excluded.free_heap,
    consecutive_fails = excluded.consecutive_fails,
    volts             = excluded.volts,
    amps              = excluded.amps,
    temp_c            = excluded.temp_c,
    soc_pct           = excluded.soc_pct,
    soh_pct           = excluded.soh_pct,
    telemetry_flags   = excluded.telemetry_flags,
    crank_count       = excluded.crank_count,
    telemetry_b64     = excluded.telemetry_b64,
    raw_state_b64     = excluded.raw_state_b64,
    status_b64        = excluded.status_b64
  where d.received_at <= now() - interval '5 seconds'
  returning true into written;
  return coalesce(written, false);
end;
$$;

comment on function public.device_live_ingest(uuid, text, text, smallint, bigint, bigint, bigint, bigint, boolean, smallint, bigint, integer, real, real, real, real, real, smallint, integer, text, text, text) is
  'device-ingest''s write: upsert the board''s device_live row unless it was written less than 5 s ago. true = written, false = rate limited. service_role only. 20261022120000.';

revoke execute on function public.device_live_ingest(uuid, text, text, smallint, bigint, bigint, bigint, bigint, boolean, smallint, bigint, integer, real, real, real, real, real, smallint, integer, text, text, text) from public, anon, authenticated;
grant  execute on function public.device_live_ingest(uuid, text, text, smallint, bigint, bigint, bigint, bigint, boolean, smallint, bigint, integer, real, real, real, real, real, smallint, integer, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- (4b) rotate_device_uplink_token - revoke and replace, all or nothing
-- ---------------------------------------------------------------------------
-- Two PostgREST calls (revoke, then insert) would leave a board with NO valid
-- token if the second failed - its old token revoked, the new one never
-- stored, every upload refused until someone noticed. One transaction here.
-- The advisory lock serialises two mints for the same board, so the second
-- revokes the first's token instead of failing on device_uplink_tokens_one_active.
create or replace function public.rotate_device_uplink_token(
  p_owner_id     uuid,
  p_device_id    text,
  p_token_sha256 text)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  new_id uuid;
begin
  perform pg_advisory_xact_lock(
    hashtextextended('device_uplink_tokens:' || p_owner_id::text || ':' || p_device_id, 0));
  update public.device_uplink_tokens
     set revoked_at = now()
   where owner_id = p_owner_id and device_id = p_device_id and revoked_at is null;
  insert into public.device_uplink_tokens (owner_id, device_id, token_sha256)
  values (p_owner_id, p_device_id, p_token_sha256)
  returning id into new_id;
  return new_id;
end;
$$;

comment on function public.rotate_device_uplink_token(uuid, text, text) is
  'device-uplink-token''s write: revoke the (owner, board) pair''s active token and store the new hash, in one transaction. service_role only. 20261022120000.';

revoke execute on function public.rotate_device_uplink_token(uuid, text, text) from public, anon, authenticated;
grant  execute on function public.rotate_device_uplink_token(uuid, text, text) to service_role;
