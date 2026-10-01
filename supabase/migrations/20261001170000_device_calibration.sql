-- The calibration state a measurement was taken under, and the app build that
-- recorded it.
--
-- ⚠️ A CURRENT READING IS ONLY AS GOOD AS THE ZERO UNDER IT, AND NOTHING SAID
-- WHICH ZERO THAT WAS. The current channel has never been zeroed on real
-- hardware; its worst-case offset through the 100 uOhm shunt is +/-200 mA,
-- larger than the parasitic draw the board exists to measure. Config has always
-- carried calibrated_at / zeroed / the trims, but only as the current value, so
-- once a board is zeroed every earlier amp-hour figure becomes indistinguishable
-- from the later ones. Firmware 0.28.0 adds the ADC frame-integrity state (CRC
-- proven / enforced, bad-frame and reinit counts) and the zero itself in
-- counts to Config's spare bytes 30-37; the app keeps one row per Config read.
--
-- ⚠️ NULL IS "NOT REPORTED", NEVER 0. A 0.22-0.27 board sends bytes 30-37 as
-- zero with the FIELDS_PRESENT bit clear, and the app stores the 0.28 fields as
-- NULL for it - "0 bad frames" would be a measurement nobody made.
--
-- Booleans are boolean here and INTEGER 0/1 on the phone; a pusher must convert
-- them explicitly, as sync.ts does for estimator_state.park_open.
--
-- NOT PUSHED BY THE APP IN BUILD 38: the local table is listed LOCAL_ONLY in
-- cloudSchemaDrift.test.ts with its reason. This file exists so the cloud shape
-- is decided and reviewed now, and a later build can push without a migration
-- racing the OTA. devices.js_build likewise has no writer yet.

create table if not exists public.device_calibration (
  owner_id         uuid    not null references auth.users(id) on delete cascade,
  device_id        text    not null,
  -- When the PHONE read Config. The board has no clock of its own until synced.
  read_at          bigint  not null,
  calibrated_at    bigint,
  volts_calibrated boolean,
  zeroed           boolean,
  zero_temp_c      double precision,
  shunt_micro_ohm  integer,
  v_gain_ppm       integer,
  v_offset_uv      integer,
  zero_counts      integer,
  crc_proven       boolean,
  crc_enforced     boolean,
  crc_bad          integer,
  reinits          integer,
  primary key (owner_id, device_id, read_at)
);

comment on table public.device_calibration is
  'One row per Config read: the calibration and ADC frame-integrity state the board reported at that moment, so any sample or crank can be traced to the zero and trims it was measured under. Owner-scoped. Not pushed by JS build 38.';
comment on column public.device_calibration.calibrated_at is
  'Epoch seconds of the last bench calibration (Config bytes 24-27). 0 = never.';
comment on column public.device_calibration.zeroed is
  'The current channel had been zeroed with the vehicle cable off the busbar. FALSE means every current and amp-hour figure carries the amplifier offset, up to +/-200 mA.';
comment on column public.device_calibration.zero_temp_c is
  'Board temperature when the zero was taken; the offset drifts with temperature from it. NULL = not reported.';
comment on column public.device_calibration.zero_counts is
  'The current-channel zero in raw ADC counts (Config bytes 34-35, int16, firmware >= 0.28.0). NULL = not reported.';
comment on column public.device_calibration.crc_proven is
  'At ADC bring-up exactly one CRC variant fitted every probe frame, so frame integrity is actually being checked (Config byte 30 bit 0, firmware >= 0.28.0). FALSE = readings are counted, not verified. NULL = not reported.';
comment on column public.device_calibration.crc_enforced is
  'Frames failing the CRC are being discarded (Config byte 30 bit 1, firmware >= 0.28.0). NULL = not reported.';
comment on column public.device_calibration.crc_bad is
  'Frames that failed the CRC since boot, saturating at 65535 (Config bytes 32-33, firmware >= 0.28.0). NULL = not reported.';
comment on column public.device_calibration.reinits is
  'ADC re-initialisations since boot, e.g. by the both-channels-zero watchdog; saturating at 255 (Config byte 31, firmware >= 0.28.0). NULL = not reported.';

alter table public.device_calibration enable row level security;

drop policy if exists device_calibration_own on public.device_calibration;
create policy device_calibration_own on public.device_calibration
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- Which app build wrote this device row. With firmware already on the row, it
-- dates every later measurement to a known pair of code versions - the
-- provenance the pre-0.28 history cannot reconstruct.
alter table public.devices add column if not exists js_build integer;

comment on column public.devices.js_build is
  'JS_BUILD (src/version.ts) of the app that last pushed this row. NULL = not reported; no build writes it yet.';
