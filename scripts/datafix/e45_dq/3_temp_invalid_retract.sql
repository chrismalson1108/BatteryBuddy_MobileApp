-- OPEN_WORK.md E44/E45 (builder A5, data quality). PREPARED, NOT RUN. Production project nykujnarummkpzvabcqc.
-- Run only on Chris's word, after the JS release that carries detectInterleave v5 / detectClock v2 / detectSpike v2.
-- One DO block: it RAISEs, and changes nothing, unless every precondition holds and every statement touches exactly
-- the expected rows. Nothing is deleted: rows are retracted (retracted_at set; the phones pull it past changed_at) or
-- inserted. Run each file once; a second run RAISEs on its preconditions.
--
-- 3. Retract the TEMP_INVALID points detectSpike v1 wrote on RIGHT-CLOCK rows whose neighbours were floor-stamped
--    rows (a power-loss boot's rows stamped from the persisted clock floor among rows already logged). On the true
--    clock (detectSpike v2, after file 2's CLOCK_SHIFTED rows) none of them is a spike:
--      1c8f5733ce6a:TEMP_INVALID:1794940343  2026-11-17 18:32:23Z  -32.88 C, the real chamber row (E44)
--      1c8f5733cfae:TEMP_INVALID:1794346821  2026-11-10 21:40:21Z  20.81 C, USB row between in-car floor rows
--      1c8f5733cfae:TEMP_INVALID:1794346831  2026-11-10 21:40:31Z  20.69 C, likewise
--      1c8f5733cfae:TEMP_INVALID:1794346841  2026-11-10 21:40:41Z  20.63 C, likewise
--    The points on the floor rows themselves (ce6a 18:32:19 / :29, cfae 21:40:18 / :28 / :38) are LEFT live: they
--    exclude those rows' temperature at their board stamps, the conservative side.
do $$
declare
  n int;
  now_s bigint := extract(epoch from now())::bigint;
begin
  select count(*) into n from public.data_annotations
   where retracted_at is null and source = 'detector' and detector = 'detectSpike' and detector_version = 1
     and kind = 'TEMP_INVALID' and from_s = to_s
     and id in ('1c8f5733ce6a:TEMP_INVALID:1794940343', '1c8f5733cfae:TEMP_INVALID:1794346821',
                '1c8f5733cfae:TEMP_INVALID:1794346831', '1c8f5733cfae:TEMP_INVALID:1794346841');
  if n <> 4 then raise exception 'E45 TEMP_INVALID retraction: expected 4 live v1 points, found %', n; end if;

  update public.data_annotations
     set retracted_at = now_s,
         note = coalesce(note || ' | ', '') || 'Retracted 2026-11 (OPEN_WORK E45): a right-clock row between floor-stamped rows; not a spike on the true clock (detectSpike v2).'
   where retracted_at is null
     and id in ('1c8f5733ce6a:TEMP_INVALID:1794940343', '1c8f5733cfae:TEMP_INVALID:1794346821',
                '1c8f5733cfae:TEMP_INVALID:1794346831', '1c8f5733cfae:TEMP_INVALID:1794346841');
  get diagnostics n = row_count;
  if n <> 4 then raise exception 'E45 TEMP_INVALID retraction: updated % rows, expected 4', n; end if;
end $$;
