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
--       (3 more runs, offset 710 s). A phone does not write these itself: the v1 rows (live or retracted) stop
--       detectClock proposing over them, and the older windows are behind every phone's detector mark.
--    The values below are detectClock v2's output on the production rows (__tests__/fixtures/dqFloorStamp_2026-11-20.json);
--    __tests__/dqFloorStamp.test.ts fails if they drift from it. Owner: the owner of the v1 / existing rows.
do $$
declare
  n int;
  now_s bigint := extract(epoch from now())::bigint;
begin
  create temp table e45_floor (id text, device_id text, from_s bigint, to_s bigint, offset_s int, uncertainty_s int,
    boot_s bigint, settime_s bigint, gap_s int, cadence_s int, rows_ int) on commit drop;
  insert into e45_floor values
      -- ce6a chamber 2026-11-17 (boots 19:00:19 and 19:41:02)
      ('1c8f5733ce6a:CLOCK_SHIFTED:1794940329', '1c8f5733ce6a', 1794940329, 1794940329, 1692, 10, 1794942020, 1794942048, 1702, 10, 1),  -- 2026-11-17 18:32:09Z..18:32:09Z
      ('1c8f5733ce6a:CLOCK_SHIFTED:1794940339', '1c8f5733ce6a', 1794940339, 1794940339, 1692, 10, 1794942020, 1794942048, 1702, 10, 1),  -- 2026-11-17 18:32:19Z..18:32:19Z
      ('1c8f5733ce6a:CLOCK_SHIFTED:1794940349', '1c8f5733ce6a', 1794940349, 1794940349, 1692, 10, 1794942020, 1794942048, 1702, 10, 1),  -- 2026-11-17 18:32:29Z..18:32:29Z
      ('1c8f5733ce6a:CLOCK_SHIFTED:1794943249', '1c8f5733ce6a', 1794943249, 1794943249, 1213, 10, 1794944462, 1794944471, null, 10, 1),  -- 2026-11-17 19:20:49Z..19:20:49Z
      -- ce4a 2026-11-10/11 (boot 00:37:30, sync 00:49:49)
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352516', '1c8f5733ce4a', 1794352516, 1794352516, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:15:16Z..23:15:16Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352526', '1c8f5733ce4a', 1794352526, 1794352526, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:15:26Z..23:15:26Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352536', '1c8f5733ce4a', 1794352536, 1794352536, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:15:36Z..23:15:36Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352546', '1c8f5733ce4a', 1794352546, 1794352546, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:15:46Z..23:15:46Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352556', '1c8f5733ce4a', 1794352556, 1794352556, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:15:56Z..23:15:56Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352566', '1c8f5733ce4a', 1794352566, 1794352566, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:16:06Z..23:16:06Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352576', '1c8f5733ce4a', 1794352576, 1794352576, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:16:16Z..23:16:16Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352586', '1c8f5733ce4a', 1794352586, 1794352586, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:16:26Z..23:16:26Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352596', '1c8f5733ce4a', 1794352596, 1794352596, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:16:36Z..23:16:36Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352606', '1c8f5733ce4a', 1794352606, 1794352606, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:16:46Z..23:16:46Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352616', '1c8f5733ce4a', 1794352616, 1794352616, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:16:56Z..23:16:56Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352626', '1c8f5733ce4a', 1794352626, 1794352626, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:17:06Z..23:17:06Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352636', '1c8f5733ce4a', 1794352636, 1794352636, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:17:16Z..23:17:16Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352646', '1c8f5733ce4a', 1794352646, 1794352646, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:17:26Z..23:17:26Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352656', '1c8f5733ce4a', 1794352656, 1794352656, 4936, 10, 1794357450, 1794358189, 4946, 10, 1),  -- 2026-11-10 23:17:36Z..23:17:36Z
      ('1c8f5733ce4a:CLOCK_SHIFTED:1794352666', '1c8f5733ce4a', 1794352666, 1794353244, 4936, 10, 1794357450, 1794358189, 4946, 10, 60),  -- 2026-11-10 23:17:46Z..23:27:24Z
      -- cfae 2026-11-10 (boots 21:38:23 POWERON and 21:48:32 WDT)
      ('1c8f5733cfae:CLOCK_SHIFTED:1794345772', '1c8f5733cfae', 1794345772, 1794345782, 940, 10, 1794346704, 1794346731, 950, 10, 2),  -- 2026-11-10 21:22:52Z..21:23:02Z
      ('1c8f5733cfae:CLOCK_SHIFTED:1794346793', '1c8f5733cfae', 1794346793, 1794346798, 539, 10, 1794347312, 1794347400, 549, 10, 2),  -- 2026-11-10 21:39:53Z..21:39:58Z
      ('1c8f5733cfae:CLOCK_SHIFTED:1794346808', '1c8f5733cfae', 1794346808, 1794346808, 539, 10, 1794347312, 1794347400, 549, 10, 1),  -- 2026-11-10 21:40:08Z..21:40:08Z
      ('1c8f5733cfae:CLOCK_SHIFTED:1794346818', '1c8f5733cfae', 1794346818, 1794346818, 539, 10, 1794347312, 1794347400, 549, 10, 1),  -- 2026-11-10 21:40:18Z..21:40:18Z
      ('1c8f5733cfae:CLOCK_SHIFTED:1794346828', '1c8f5733cfae', 1794346828, 1794346828, 539, 10, 1794347312, 1794347400, 549, 10, 1),  -- 2026-11-10 21:40:28Z..21:40:28Z
      ('1c8f5733cfae:CLOCK_SHIFTED:1794346838', '1c8f5733cfae', 1794346838, 1794346838, 539, 10, 1794347312, 1794347400, 549, 10, 1),  -- 2026-11-10 21:40:38Z..21:40:38Z
      ('1c8f5733cfae:CLOCK_SHIFTED:1794346848', '1c8f5733cfae', 1794346848, 1794346860, 539, 10, 1794347312, 1794347400, 549, 10, 3),  -- 2026-11-10 21:40:48Z..21:41:00Z
      -- cfae 2026-11-16 battery swap (boot 18:54:04)
      ('1c8f5733cfae:CLOCK_SHIFTED:1794853450', '1c8f5733cfae', 1794853450, 1794853450, 1802, 10, 1794855244, 1794855253, 1812, 10, 1),  -- 2026-11-16 18:24:10Z..18:24:10Z
      -- cfae 2026-11-05 USB bench (boot 19:46:34, synced 19:49:06; the v1 CLOCK_SHIFTED 19:34:45)
      ('1c8f5733cfae:CLOCK_SHIFTED:1793907285', '1c8f5733cfae', 1793907285, 1793907286, 710, 10, 1793907995, 1793908146, 720, 10, 2),  -- 2026-11-05 19:34:45Z..19:34:46Z
      ('1c8f5733cfae:CLOCK_SHIFTED:1793907295', '1c8f5733cfae', 1793907295, 1793907296, 710, 10, 1793907995, 1793908146, 720, 10, 2),  -- 2026-11-05 19:34:55Z..19:34:56Z
      ('1c8f5733cfae:CLOCK_SHIFTED:1793907305', '1c8f5733cfae', 1793907305, 1793907306, 710, 10, 1793907995, 1793908146, 720, 10, 2),  -- 2026-11-05 19:35:05Z..19:35:06Z
      ('1c8f5733cfae:CLOCK_SHIFTED:1793907315', '1c8f5733cfae', 1793907315, 1793907426, 710, 10, 1793907995, 1793908146, 720, 10, 15)  -- 2026-11-05 19:35:15Z..19:37:06Z
  ;
  select count(*) into n from e45_floor;
  if n <> 32 then raise exception 'E45 clock: expected 32 rule-3 rows in the table, found %', n; end if;

  -- Preconditions: both v1 rows live and as described.
  select count(*) into n from public.data_annotations
   where retracted_at is null and source = 'detector' and detector = 'detectClock' and detector_version = 1
     and ((id = '1c8f5733ce4a:CLOCK_SHIFTED:1794352514' and from_s = 1794352514 and to_s = 1794353244
           and (params->>'offset_s')::int = 4936)
       or (id = '1c8f5733cfae:CLOCK_SHIFTED:1793907285' and from_s = 1793907285 and to_s = 1793907426
           and (params->>'offset_s')::int = 710));
  if n <> 2 then raise exception 'E45 clock: expected the 2 live v1 rows, found %', n; end if;
  -- No other CLOCK_SHIFTED row of these boards overlaps a run (live or retracted, any source).
  select count(*) into n from public.data_annotations d join e45_floor f
    on d.device_id = f.device_id and d.kind = 'CLOCK_SHIFTED' and d.from_s <= f.to_s and coalesce(d.to_s, 9223372036854775807) >= f.from_s
   where d.id not in ('1c8f5733ce4a:CLOCK_SHIFTED:1794352514', '1c8f5733cfae:CLOCK_SHIFTED:1793907285');
  if n <> 0 then raise exception 'E45 clock: % other CLOCK_SHIFTED rows overlap the runs', n; end if;
  -- None of the new ids exists yet (the cfae 11-05 id is the narrowed row, b).
  select count(*) into n from public.data_annotations d join e45_floor f on d.id = f.id
   where f.id <> '1c8f5733cfae:CLOCK_SHIFTED:1793907285';
  if n <> 0 then raise exception 'E45 clock: % of the new ids already exist', n; end if;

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
    from e45_floor f
   where d.id = f.id and d.id = '1c8f5733cfae:CLOCK_SHIFTED:1793907285' and d.retracted_at is null;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'E45 clock: narrowed % cfae rows, expected 1', n; end if;

  -- c. Insert the other 31 runs, each under its board's owner.
  insert into public.data_annotations
    (owner_id, id, device_id, kind, from_s, to_s, source, detector, detector_version, params, note, retracted_at,
     created_at, updated_at)
  select o.owner_id, f.id, f.device_id, 'CLOCK_SHIFTED', f.from_s, f.to_s, 'detector', 'detectClock', 2,
         jsonb_build_object('offset_s', f.offset_s, 'uncertainty_s', f.uncertainty_s, 'board_clock', 1,
           'rule', 'floor-stamp', 'boot_s', f.boot_s, 'settime_s', f.settime_s, 'settime_source', 'up',
           'gap_s', f.gap_s, 'cadence_s', f.cadence_s, 'rows', f.rows_),
         'Inserted 2026-11 (OPEN_WORK E45 datafix): detectClock v2 floor-stamp run.', null, now_s, now_s
    from e45_floor f
    join (select distinct device_id, owner_id from public.data_annotations
           where device_id in ('1c8f5733ce6a', '1c8f5733ce4a', '1c8f5733cfae')) o on o.device_id = f.device_id
   where f.id <> '1c8f5733cfae:CLOCK_SHIFTED:1793907285';
  get diagnostics n = row_count;
  if n <> 31 then raise exception 'E45 clock: inserted % rows, expected 31 (one owner per board)', n; end if;
end $$;
