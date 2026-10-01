-- A firmware release without its CRC-32 can no longer be published.
--
-- ⚠️ 20260925080000 LEFT crc32 NULLABLE ON PURPOSE, AND THE REASON HAS EXPIRED.
-- Releases published before that column existed had no CRC, so the column could
-- not be required; the app refused to install a release whose crc32 is NULL
-- (firmware.tsx) and that was the guard. Every row since has been written by
-- release_publish.py with binascii.crc32 of the image, and on 2026-10-01 the
-- lead counted 0 of the live firmware_releases rows with crc32 NULL or 0.
--
-- ⚠️ ZERO IS REFUSED TOO, NOT JUST NULL. Firmware up to 0.27 skipped the
-- verification when the expected CRC was 0 (`if (expected_crc && ...)` in
-- Ota.cpp finish()), so a row carrying 0 would have turned the only integrity
-- check on a five-thousand-write BLE transfer off without anyone noticing.
-- 0.28 refuses crc 0 at OtaBegin and compares unconditionally; this makes the
-- publishing side say the same thing. (A real image whose CRC-32 is exactly 0
-- is a one-in-four-billion event; the release workflow would fail loudly here
-- and a rebuild with any change publishes.)
--
-- NOT VALID then VALIDATE: the add takes a brief lock and the validate scans
-- without blocking the release workflow's writes.

alter table public.firmware_releases drop constraint if exists firmware_releases_crc32_present;
alter table public.firmware_releases add constraint firmware_releases_crc32_present
  check (crc32 is not null and crc32 <> 0) not valid;
alter table public.firmware_releases validate constraint firmware_releases_crc32_present;

comment on column public.firmware_releases.crc32 is
  'CRC-32/IEEE of the image, as the device computes it (crc32Update in src/Ota.cpp). Sent to the device at OtaBegin so it verifies against the published build rather than against the bytes the app happened to download. Required and non-zero (firmware_releases_crc32_present): firmware before 0.28.0 skipped verification for an expected CRC of 0. bigint because CRC-32 is unsigned 32-bit and Postgres integer is signed.';
