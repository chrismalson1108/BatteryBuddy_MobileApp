-- The device checks CRC-32, so the CRC-32 has to be PUBLISHED.
--
-- ⚠️ WITHOUT THIS COLUMN THE INTEGRITY CHECK IS CIRCULAR. The app downloads the
-- image, computes a CRC over whatever bytes arrived, and hands that to the
-- device, which then confirms that the bytes it received match the CRC of the
-- bytes the app received. A download corrupted in transit passes perfectly:
-- both halves agree about the same wrong image.
--
-- Publishing the CRC alongside the binary closes the loop. The device now
-- verifies against what the BUILD produced, so corruption anywhere between the
-- runner and the flash is caught before the boot pointer moves.
--
-- ⚠️ WHY NOT VERIFY THE sha256 THAT IS ALREADY HERE. Two reasons, and the
-- second is the real one:
--
--   1. There is no hashing primitive in the app. expo-crypto is a NATIVE
--      module, so adding it moves the Expo fingerprint and strands every
--      installed build on an OTA channel it can no longer reach - for a check
--      that is not the one the device performs anyway.
--   2. The device verifies CRC-32 and nothing else. A SHA-256 match in the app
--      would prove the download was clean and prove nothing about what
--      survived five thousand BLE writes. The CRC is the check that covers the
--      part most likely to go wrong.
--
-- sha256 stays for provenance - it identifies the artifact exactly, and the
-- object path is keyed on it.

alter table public.firmware_releases
  add column if not exists crc32 bigint;

comment on column public.firmware_releases.crc32 is
  'CRC-32/IEEE of the image, as the device computes it (crc32Update in src/Ota.cpp). Sent to the device at OtaBegin so it verifies against the published build rather than against the bytes the app happened to download. bigint because CRC-32 is unsigned 32-bit and Postgres integer is signed.';

-- ⚠️ NULLABLE, AND THE APP MUST REFUSE AN UPDATE WITHOUT IT. Any release
-- published before this column existed has no CRC, and defaulting to 0 would
-- be worse than null: the firmware treats an expected CRC of 0 as "do not
-- verify" (`if (expected_crc && ...)`), so a zero default would silently turn
-- the integrity check off for exactly those releases.
