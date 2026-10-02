-- JS build 41: the board's storage health, and history every phone can read.
--
-- !! WHY. On 2026-10-01 Lukesmobile's board panicked ~10 s after every crank
-- because its flash had filled (firmware docs/CRASH_2026-10-01_LFS_NOSPC.md).
-- Two things kept that out of sight:
--   1. Nothing on the wire said how full the board's flash was. Firmware 0.30.0
--      reports it in RawState (bytes 75, 93-95, 121); build 41 stores it here,
--      on the estimator_state row it arrives with.
--   2. Each phone showed only what that phone had recorded. link_events and
--      app_events were pushed and never pulled, so Chris's phone could not see
--      the PANICs Luke's phone saw. Build 41 pulls both past a synced_at mark,
--      the pattern every other pulled table uses.
--
-- Additive and nullable apart from synced_at, whose constant default makes the
-- ADD COLUMN metadata-only (no table rewrite). Builds 40 and earlier never send
-- the new estimator columns and never read synced_at, so applying this before
-- build 41 is harmless; build 41 needs it applied first.

-- 1. Storage health, firmware 0.30.0+ (RawFlag.STORE_HEALTH). NULL = the board
--    did not report it (older firmware), never 0.
alter table public.estimator_state add column if not exists fs_free_blocks     integer;
alter table public.estimator_state add column if not exists fs_free_min_blocks integer;
alter table public.estimator_state add column if not exists waves_stored       integer;
alter table public.estimator_state add column if not exists last_save_result   integer;
alter table public.estimator_state add column if not exists saves_refused      integer;

comment on column public.estimator_state.fs_free_blocks is
  'Free 4 KB blocks on the board''s LittleFS partition (224 total) when read; saturates at 255. Firmware 0.30.0+. NULL = not reported.';
comment on column public.estimator_state.fs_free_min_blocks is
  'The lowest free-block count the board saw since it booted. Firmware 0.30.0+. NULL = not reported.';
comment on column public.estimator_state.waves_stored is
  'Crank waveform slot files on the board (of 12). Firmware 0.30.0+. NULL = not reported.';
comment on column public.estimator_state.last_save_result is
  'Result of the board''s last crank save: 0 none this boot, 1 ok, 2 refused for lack of space, 3 write failed, 4 waveform ok but summary refused. Firmware 0.30.0+.';
comment on column public.estimator_state.saves_refused is
  'Flash writes the board refused for lack of space since it booted (saturates at 255). Firmware 0.30.0+.';

-- 2. synced_at on the two history tables, so a second phone can pull them.
alter table public.link_events add column if not exists synced_at timestamptz not null default now();
alter table public.app_events  add column if not exists synced_at timestamptz not null default now();

comment on column public.link_events.synced_at is
  'When this row was first mirrored (DEFAULT now() on insert; no upsert or trigger moves it). The pull watermark, as on the other pulled tables.';
comment on column public.app_events.synced_at is
  'When this row was first mirrored (DEFAULT now() on insert; no upsert or trigger moves it). The pull watermark, as on the other pulled tables.';

create index if not exists idx_link_events_synced on public.link_events (owner_id, synced_at);
create index if not exists idx_app_events_synced  on public.app_events  (owner_id, synced_at);
