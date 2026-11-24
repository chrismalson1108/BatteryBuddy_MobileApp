-- OPEN_WORK.md E44/E45 (builder A5, data quality). PREPARED, NOT RUN. Production project nykujnarummkpzvabcqc.
-- Run only on Chris's word, after the JS release that carries detectInterleave v5 / detectClock v2 / detectSpike v2.
-- One DO block: it RAISEs, and changes nothing, unless every precondition holds and every statement touches exactly
-- the expected rows. Nothing is deleted: rows are retracted (retracted_at set; the phones pull it past changed_at) or
-- inserted. Run each file once; a second run RAISEs on its preconditions.
--
-- 2. CLOCK_SHIFTED for the rows power-loss boots logged before their first SetTime (detectClock v2, rule 3
--    'floor-stamp'), run by run so that no right-clock row is inside an interval:
--    a. RETRACT 1c8f5733ce4a:CLOCK_SHIFTED:1794352514 (v1, gap rule, 2026-11-10 23:15:14Z..23:27:24Z, offset 4936 s):
--       it covers the 75 floor rows AND 15 right-clock rows (23:15:21..23:17:41Z), which trueEpoch moved +4936 s.
--    b. NARROW IN PLACE 1c8f5733cfae:CLOCK_SHIFTED:1793907285 (v1, gap rule, 2026-11-05 19:34:45Z..19:37:06Z, offset
--       710 s): it covers 3 right-clock rows (19:34:50, 19:35:00, 19:35:11Z, the 11.99 V stream). Its id is rule 3's
--       first run's own id, so it cannot be retracted and re-inserted: to_s, params and detector_version become rule
--       3's, updated_at moves forward (phones take the newer row; the cloud guard keeps it).
--    c. INSERT rule 3's other runs: ce6a 2026-11-17 (18:32:09/19/29Z offset 1692 s; 19:20:49Z offset 1213 s),
--       ce4a 2026-11-10 (75 rows in 16 runs, offset 4936 s), cfae 2026-11-10 (21:22:52-21:23:02Z offset 940 s;
--       21:39:53-21:41:00Z in 6 runs, offset 539 s), cfae 2026-11-16 18:24:10Z (offset 1802 s), cfae 2026-11-05
--       19:34-19:37Z (3 more runs, offset 710 s) and cfae 2026-11-05 21:58:19-21:59:21Z (the install, 6 runs, offset
--       923 s; 21:59:11 / :21 lie outside the BENCH row and the live INTERLEAVED). Phones do not write these
--       themselves: the v1 rows (live or retracted) stop detectClock proposing over theirs; the 11-05 and 11-10
--       windows are, or soon will be, past a phone's 14-day raw-row horizon (sync.ts SAMPLE_PULL_FLOOR_S, raw rows
--       pruned at 14 days); and the 11-16 / 11-17 windows are behind every installed phone's detector mark.
--    No temporary table and no DDL: the runs are one jsonb literal read with jsonb_to_recordset.
--    RUN PROMPTLY after the release: a phone that judges these windows first (the 11-16 / 11-17 ones are inside
--    14 days) writes the same ids, and the "new ids" precondition then RAISEs - diff the existing ids against the list
--    and remove those entries from the jsonb list, then run again. Nothing else needs editing: every expected count
--    (runs, narrowed, inserted) is derived from the list. Each listed id must still match exactly (no existing row
--    under it, except the cfae 11-05 v1 row it narrows, which must be live and as described while it is listed).
--    The values below are detectClock v2's output on the production rows (__tests__/fixtures/dqFloorStamp_2026-11-20.json);
--    __tests__/dqFloorStamp.test.ts fails if they drift from it. Owner: the owner of the v1 / existing rows.
-- The runs (id, board-clock interval in the stamps):
--      ce6a chamber 2026-11-17 (boots 19:00:19 and 19:41:02)
--        1c8f5733ce6a:CLOCK_SHIFTED:1794940329  2026-11-17 18:32:09Z..18:32:09Z
--        1c8f5733ce6a:CLOCK_SHIFTED:1794940339  2026-11-17 18:32:19Z..18:32:19Z
--        1c8f5733ce6a:CLOCK_SHIFTED:1794940349  2026-11-17 18:32:29Z..18:32:29Z
--        1c8f5733ce6a:CLOCK_SHIFTED:1794943249  2026-11-17 19:20:49Z..19:20:49Z
--      ce4a 2026-11-10/11 (boot 00:37:30, sync 00:49:49)
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352516  2026-11-10 23:15:16Z..23:15:16Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352526  2026-11-10 23:15:26Z..23:15:26Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352536  2026-11-10 23:15:36Z..23:15:36Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352546  2026-11-10 23:15:46Z..23:15:46Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352556  2026-11-10 23:15:56Z..23:15:56Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352566  2026-11-10 23:16:06Z..23:16:06Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352576  2026-11-10 23:16:16Z..23:16:16Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352586  2026-11-10 23:16:26Z..23:16:26Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352596  2026-11-10 23:16:36Z..23:16:36Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352606  2026-11-10 23:16:46Z..23:16:46Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352616  2026-11-10 23:16:56Z..23:16:56Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352626  2026-11-10 23:17:06Z..23:17:06Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352636  2026-11-10 23:17:16Z..23:17:16Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352646  2026-11-10 23:17:26Z..23:17:26Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352656  2026-11-10 23:17:36Z..23:17:36Z
--        1c8f5733ce4a:CLOCK_SHIFTED:1794352666  2026-11-10 23:17:46Z..23:27:24Z
--      cfae 2026-11-10 (boots 21:38:23 POWERON and 21:48:32 WDT)
--        1c8f5733cfae:CLOCK_SHIFTED:1794345772  2026-11-10 21:22:52Z..21:23:02Z
--        1c8f5733cfae:CLOCK_SHIFTED:1794346793  2026-11-10 21:39:53Z..21:39:58Z
--        1c8f5733cfae:CLOCK_SHIFTED:1794346808  2026-11-10 21:40:08Z..21:40:08Z
--        1c8f5733cfae:CLOCK_SHIFTED:1794346818  2026-11-10 21:40:18Z..21:40:18Z
--        1c8f5733cfae:CLOCK_SHIFTED:1794346828  2026-11-10 21:40:28Z..21:40:28Z
--        1c8f5733cfae:CLOCK_SHIFTED:1794346838  2026-11-10 21:40:38Z..21:40:38Z
--        1c8f5733cfae:CLOCK_SHIFTED:1794346848  2026-11-10 21:40:48Z..21:41:00Z
--      cfae 2026-11-16 battery swap (boot 18:54:04)
--        1c8f5733cfae:CLOCK_SHIFTED:1794853450  2026-11-16 18:24:10Z..18:24:10Z
--      cfae 2026-11-05 USB bench (boot 19:46:34, synced 19:49:06; the v1 CLOCK_SHIFTED 19:34:45)
--        1c8f5733cfae:CLOCK_SHIFTED:1793907285  2026-11-05 19:34:45Z..19:34:46Z
--        1c8f5733cfae:CLOCK_SHIFTED:1793907295  2026-11-05 19:34:55Z..19:34:56Z
--        1c8f5733cfae:CLOCK_SHIFTED:1793907305  2026-11-05 19:35:05Z..19:35:06Z
--        1c8f5733cfae:CLOCK_SHIFTED:1793907315  2026-11-05 19:35:15Z..19:37:06Z
--      cfae 2026-11-05 install (boot 22:13:42, synced 22:14:54; rows 21:59:11/21:21 outside BENCH)
--        1c8f5733cfae:CLOCK_SHIFTED:1793915899  2026-11-05 21:58:19Z..21:58:21Z
--        1c8f5733cfae:CLOCK_SHIFTED:1793915911  2026-11-05 21:58:31Z..21:58:31Z
--        1c8f5733cfae:CLOCK_SHIFTED:1793915921  2026-11-05 21:58:41Z..21:58:41Z
--        1c8f5733cfae:CLOCK_SHIFTED:1793915931  2026-11-05 21:58:51Z..21:58:51Z
--        1c8f5733cfae:CLOCK_SHIFTED:1793915941  2026-11-05 21:59:01Z..21:59:01Z
--        1c8f5733cfae:CLOCK_SHIFTED:1793915951  2026-11-05 21:59:11Z..21:59:21Z
do $$
declare
  n int;
  n_narrow int;   -- 1 if the cfae 11-05 v1 id is in the list (narrowed in place), else 0
  n_insert int;   -- every other listed run
  now_s bigint := extract(epoch from now())::bigint;
  runs jsonb := '[
      {"id": "1c8f5733ce6a:CLOCK_SHIFTED:1794940329", "device_id": "1c8f5733ce6a", "from_s": 1794940329, "to_s": 1794940329, "offset_s": 1692, "uncertainty_s": 10, "boot_s": 1794942020, "settime_s": 1794942048, "gap_s": 1702, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce6a:CLOCK_SHIFTED:1794940339", "device_id": "1c8f5733ce6a", "from_s": 1794940339, "to_s": 1794940339, "offset_s": 1692, "uncertainty_s": 10, "boot_s": 1794942020, "settime_s": 1794942048, "gap_s": 1702, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce6a:CLOCK_SHIFTED:1794940349", "device_id": "1c8f5733ce6a", "from_s": 1794940349, "to_s": 1794940349, "offset_s": 1692, "uncertainty_s": 10, "boot_s": 1794942020, "settime_s": 1794942048, "gap_s": 1702, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce6a:CLOCK_SHIFTED:1794943249", "device_id": "1c8f5733ce6a", "from_s": 1794943249, "to_s": 1794943249, "offset_s": 1213, "uncertainty_s": 10, "boot_s": 1794944462, "settime_s": 1794944471, "gap_s": null, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352516", "device_id": "1c8f5733ce4a", "from_s": 1794352516, "to_s": 1794352516, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352526", "device_id": "1c8f5733ce4a", "from_s": 1794352526, "to_s": 1794352526, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352536", "device_id": "1c8f5733ce4a", "from_s": 1794352536, "to_s": 1794352536, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352546", "device_id": "1c8f5733ce4a", "from_s": 1794352546, "to_s": 1794352546, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352556", "device_id": "1c8f5733ce4a", "from_s": 1794352556, "to_s": 1794352556, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352566", "device_id": "1c8f5733ce4a", "from_s": 1794352566, "to_s": 1794352566, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352576", "device_id": "1c8f5733ce4a", "from_s": 1794352576, "to_s": 1794352576, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352586", "device_id": "1c8f5733ce4a", "from_s": 1794352586, "to_s": 1794352586, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352596", "device_id": "1c8f5733ce4a", "from_s": 1794352596, "to_s": 1794352596, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352606", "device_id": "1c8f5733ce4a", "from_s": 1794352606, "to_s": 1794352606, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352616", "device_id": "1c8f5733ce4a", "from_s": 1794352616, "to_s": 1794352616, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352626", "device_id": "1c8f5733ce4a", "from_s": 1794352626, "to_s": 1794352626, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352636", "device_id": "1c8f5733ce4a", "from_s": 1794352636, "to_s": 1794352636, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352646", "device_id": "1c8f5733ce4a", "from_s": 1794352646, "to_s": 1794352646, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352656", "device_id": "1c8f5733ce4a", "from_s": 1794352656, "to_s": 1794352656, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733ce4a:CLOCK_SHIFTED:1794352666", "device_id": "1c8f5733ce4a", "from_s": 1794352666, "to_s": 1794353244, "offset_s": 4936, "uncertainty_s": 10, "boot_s": 1794357450, "settime_s": 1794358189, "gap_s": 4946, "cadence_s": 10, "rows_": 60},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1794345772", "device_id": "1c8f5733cfae", "from_s": 1794345772, "to_s": 1794345782, "offset_s": 940, "uncertainty_s": 10, "boot_s": 1794346704, "settime_s": 1794346731, "gap_s": 950, "cadence_s": 10, "rows_": 2},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1794346793", "device_id": "1c8f5733cfae", "from_s": 1794346793, "to_s": 1794346798, "offset_s": 539, "uncertainty_s": 10, "boot_s": 1794347312, "settime_s": 1794347400, "gap_s": 549, "cadence_s": 10, "rows_": 2},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1794346808", "device_id": "1c8f5733cfae", "from_s": 1794346808, "to_s": 1794346808, "offset_s": 539, "uncertainty_s": 10, "boot_s": 1794347312, "settime_s": 1794347400, "gap_s": 549, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1794346818", "device_id": "1c8f5733cfae", "from_s": 1794346818, "to_s": 1794346818, "offset_s": 539, "uncertainty_s": 10, "boot_s": 1794347312, "settime_s": 1794347400, "gap_s": 549, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1794346828", "device_id": "1c8f5733cfae", "from_s": 1794346828, "to_s": 1794346828, "offset_s": 539, "uncertainty_s": 10, "boot_s": 1794347312, "settime_s": 1794347400, "gap_s": 549, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1794346838", "device_id": "1c8f5733cfae", "from_s": 1794346838, "to_s": 1794346838, "offset_s": 539, "uncertainty_s": 10, "boot_s": 1794347312, "settime_s": 1794347400, "gap_s": 549, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1794346848", "device_id": "1c8f5733cfae", "from_s": 1794346848, "to_s": 1794346860, "offset_s": 539, "uncertainty_s": 10, "boot_s": 1794347312, "settime_s": 1794347400, "gap_s": 549, "cadence_s": 10, "rows_": 3},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1794853450", "device_id": "1c8f5733cfae", "from_s": 1794853450, "to_s": 1794853450, "offset_s": 1802, "uncertainty_s": 10, "boot_s": 1794855244, "settime_s": 1794855253, "gap_s": 1812, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793907285", "device_id": "1c8f5733cfae", "from_s": 1793907285, "to_s": 1793907286, "offset_s": 710, "uncertainty_s": 10, "boot_s": 1793907995, "settime_s": 1793908146, "gap_s": 720, "cadence_s": 10, "rows_": 2},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793907295", "device_id": "1c8f5733cfae", "from_s": 1793907295, "to_s": 1793907296, "offset_s": 710, "uncertainty_s": 10, "boot_s": 1793907995, "settime_s": 1793908146, "gap_s": 720, "cadence_s": 10, "rows_": 2},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793907305", "device_id": "1c8f5733cfae", "from_s": 1793907305, "to_s": 1793907306, "offset_s": 710, "uncertainty_s": 10, "boot_s": 1793907995, "settime_s": 1793908146, "gap_s": 720, "cadence_s": 10, "rows_": 2},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793907315", "device_id": "1c8f5733cfae", "from_s": 1793907315, "to_s": 1793907426, "offset_s": 710, "uncertainty_s": 10, "boot_s": 1793907995, "settime_s": 1793908146, "gap_s": 720, "cadence_s": 10, "rows_": 15},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793915899", "device_id": "1c8f5733cfae", "from_s": 1793915899, "to_s": 1793915901, "offset_s": 923, "uncertainty_s": 10, "boot_s": 1793916822, "settime_s": 1793916894, "gap_s": 933, "cadence_s": 10, "rows_": 3},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793915911", "device_id": "1c8f5733cfae", "from_s": 1793915911, "to_s": 1793915911, "offset_s": 923, "uncertainty_s": 10, "boot_s": 1793916822, "settime_s": 1793916894, "gap_s": 933, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793915921", "device_id": "1c8f5733cfae", "from_s": 1793915921, "to_s": 1793915921, "offset_s": 923, "uncertainty_s": 10, "boot_s": 1793916822, "settime_s": 1793916894, "gap_s": 933, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793915931", "device_id": "1c8f5733cfae", "from_s": 1793915931, "to_s": 1793915931, "offset_s": 923, "uncertainty_s": 10, "boot_s": 1793916822, "settime_s": 1793916894, "gap_s": 933, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793915941", "device_id": "1c8f5733cfae", "from_s": 1793915941, "to_s": 1793915941, "offset_s": 923, "uncertainty_s": 10, "boot_s": 1793916822, "settime_s": 1793916894, "gap_s": 933, "cadence_s": 10, "rows_": 1},
      {"id": "1c8f5733cfae:CLOCK_SHIFTED:1793915951", "device_id": "1c8f5733cfae", "from_s": 1793915951, "to_s": 1793915961, "offset_s": 923, "uncertainty_s": 10, "boot_s": 1793916822, "settime_s": 1793916894, "gap_s": 933, "cadence_s": 10, "rows_": 2}
  ]'::jsonb;
begin
  -- The expected counts come from the list itself, so removing ids a phone already wrote needs no other edit.
  -- Every listed run must be well formed: a deterministic id for its own board and first row, a closed interval.
  select count(*) into n from jsonb_to_recordset(runs) as f(id text, device_id text, from_s bigint, to_s bigint, offset_s int, uncertainty_s int, boot_s bigint, settime_s bigint, gap_s int, cadence_s int, rows_ int)
   where f.id is distinct from (f.device_id || ':CLOCK_SHIFTED:' || f.from_s::text)
      or f.device_id not in ('1c8f5733ce6a', '1c8f5733ce4a', '1c8f5733cfae')
      or f.to_s is null or f.to_s < f.from_s or f.offset_s is null or f.offset_s <= 30;
  if n <> 0 then raise exception 'E45 clock: % malformed runs in the list', n; end if;
  select count(*) into n from (select f.id from jsonb_to_recordset(runs) as f(id text, device_id text, from_s bigint, to_s bigint, offset_s int, uncertainty_s int, boot_s bigint, settime_s bigint, gap_s int, cadence_s int, rows_ int) group by f.id having count(*) > 1) dup;
  if n <> 0 then raise exception 'E45 clock: % ids listed twice', n; end if;
  select count(*) filter (where f.id = '1c8f5733cfae:CLOCK_SHIFTED:1793907285'),
         count(*) filter (where f.id <> '1c8f5733cfae:CLOCK_SHIFTED:1793907285')
    into n_narrow, n_insert from jsonb_to_recordset(runs) as f(id text, device_id text, from_s bigint, to_s bigint, offset_s int, uncertainty_s int, boot_s bigint, settime_s bigint, gap_s int, cadence_s int, rows_ int);

  -- Preconditions: the ce4a v1 row live and as described; the cfae 11-05 v1 row too, when its id is listed.
  select count(*) into n from public.data_annotations
   where retracted_at is null and source = 'detector' and detector = 'detectClock' and detector_version = 1
     and id = '1c8f5733ce4a:CLOCK_SHIFTED:1794352514' and from_s = 1794352514 and to_s = 1794353244
     and (params->>'offset_s')::int = 4936;
  if n <> 1 then raise exception 'E45 clock: expected the live ce4a v1 row, found %', n; end if;
  select count(*) into n from public.data_annotations
   where retracted_at is null and source = 'detector' and detector = 'detectClock' and detector_version = 1
     and id = '1c8f5733cfae:CLOCK_SHIFTED:1793907285' and from_s = 1793907285 and to_s = 1793907426
     and (params->>'offset_s')::int = 710;
  if n <> n_narrow then raise exception 'E45 clock: expected % live cfae 11-05 v1 rows, found %', n_narrow, n; end if;
  -- No other CLOCK_SHIFTED row of these boards overlaps a run (live or retracted, any source).
  select count(*) into n from public.data_annotations d join jsonb_to_recordset(runs) as f(id text, device_id text, from_s bigint, to_s bigint, offset_s int, uncertainty_s int, boot_s bigint, settime_s bigint, gap_s int, cadence_s int, rows_ int)
    on d.device_id = f.device_id and d.kind = 'CLOCK_SHIFTED' and d.from_s <= f.to_s and coalesce(d.to_s, 9223372036854775807) >= f.from_s
   where d.id <> '1c8f5733ce4a:CLOCK_SHIFTED:1794352514'
     and not (d.id = '1c8f5733cfae:CLOCK_SHIFTED:1793907285' and n_narrow = 1);
  if n <> 0 then raise exception 'E45 clock: % other CLOCK_SHIFTED rows overlap the runs', n; end if;
  -- None of the new ids exists yet (the cfae 11-05 19:34:45 id is the narrowed row, b).
  select count(*) into n from public.data_annotations d join jsonb_to_recordset(runs) as f(id text, device_id text, from_s bigint, to_s bigint, offset_s int, uncertainty_s int, boot_s bigint, settime_s bigint, gap_s int, cadence_s int, rows_ int) on d.id = f.id
   where f.id <> '1c8f5733cfae:CLOCK_SHIFTED:1793907285';
  if n <> 0 then raise exception 'E45 clock: % of the new ids already exist (diff them, remove them from the list)', n; end if;

  -- a. Retract the ce4a v1 row.
  update public.data_annotations
     set retracted_at = now_s,
         note = coalesce(note || ' | ', '') || 'Retracted 2026-11 (OPEN_WORK E45): covered 15 right-clock rows (23:15:21-23:17:41Z); replaced by detectClock v2 floor-stamp runs.'
   where id = '1c8f5733ce4a:CLOCK_SHIFTED:1794352514' and retracted_at is null;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'E45 clock: retracted % ce4a rows, expected 1', n; end if;

  -- b. Narrow the cfae 11-05 v1 row to rule 3's first run.
  update public.data_annotations d
     set to_s = f.to_s, detector_version = 2, updated_at = greatest(d.updated_at + 1, now_s),
         params = jsonb_build_object('offset_s', f.offset_s, 'uncertainty_s', f.uncertainty_s, 'board_clock', 1,
           'rule', 'floor-stamp', 'boot_s', f.boot_s, 'settime_s', f.settime_s, 'settime_source', 'up',
           'gap_s', f.gap_s, 'cadence_s', f.cadence_s, 'rows', f.rows_),
         note = coalesce(d.note || ' | ', '') || 'Narrowed 2026-11 (OPEN_WORK E45): v1 covered 3 right-clock rows; now detectClock v2 floor-stamp run 1 of 4.'
    from jsonb_to_recordset(runs) as f(id text, device_id text, from_s bigint, to_s bigint, offset_s int, uncertainty_s int, boot_s bigint, settime_s bigint, gap_s int, cadence_s int, rows_ int)
   where d.id = f.id and d.id = '1c8f5733cfae:CLOCK_SHIFTED:1793907285' and d.retracted_at is null;
  get diagnostics n = row_count;
  if n <> n_narrow then raise exception 'E45 clock: narrowed % cfae rows, expected %', n, n_narrow; end if;

  -- c. Insert every other listed run (37 as prepared), each under its board's owner.
  insert into public.data_annotations
    (owner_id, id, device_id, kind, from_s, to_s, source, detector, detector_version, params, note, retracted_at,
     created_at, updated_at)
  select o.owner_id, f.id, f.device_id, 'CLOCK_SHIFTED', f.from_s, f.to_s, 'detector', 'detectClock', 2,
         jsonb_build_object('offset_s', f.offset_s, 'uncertainty_s', f.uncertainty_s, 'board_clock', 1,
           'rule', 'floor-stamp', 'boot_s', f.boot_s, 'settime_s', f.settime_s, 'settime_source', 'up',
           'gap_s', f.gap_s, 'cadence_s', f.cadence_s, 'rows', f.rows_),
         'Inserted 2026-11 (OPEN_WORK E45 datafix): detectClock v2 floor-stamp run.', null, now_s, now_s
    from jsonb_to_recordset(runs) as f(id text, device_id text, from_s bigint, to_s bigint, offset_s int, uncertainty_s int, boot_s bigint, settime_s bigint, gap_s int, cadence_s int, rows_ int)
    join (select distinct device_id, owner_id from public.data_annotations
           where device_id in ('1c8f5733ce6a', '1c8f5733ce4a', '1c8f5733cfae')) o on o.device_id = f.device_id
   where f.id <> '1c8f5733cfae:CLOCK_SHIFTED:1793907285';
  get diagnostics n = row_count;
  if n <> n_insert then raise exception 'E45 clock: inserted % rows, expected % (one owner per board)', n, n_insert; end if;
end $$;
