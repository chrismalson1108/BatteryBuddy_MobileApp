-- OPEN_WORK.md E44/E45 (builder A5, data quality). PREPARED, NOT RUN. Production project nykujnarummkpzvabcqc.
-- Run only on Chris's word, after the JS release that carries detectInterleave v5 / detectClock v2 / detectSpike v2.
-- One DO block: it RAISEs, and changes nothing, unless every precondition holds and every statement touches exactly
-- the expected rows. Nothing is deleted: rows are retracted (retracted_at set; the phones pull it past changed_at) or
-- inserted. Run each file once; a second run RAISEs on its preconditions.
--
-- 1. Retract the two INTERLEAVED v4 rows the E44 verifier classified FALSE (E31's pattern: load-edge rows 1 s after a
--    cadence row while the current flaps at the 0.5 A threshold). detectInterleave v5 drops no row in either; on every
--    board's full history only these two windows change (__tests__/interleaveLoadEdge.test.ts, the PR).
--      1c8f5733cfae:INTERLEAVED:1794894784  2026-11-17 05:53:04Z..05:54:37Z  v4  {rows 5, overlap 5}
--      1c8f5733ce4a:INTERLEAVED:1794697181  2026-11-14 22:59:41Z..23:01:02Z  v4  {rows 8, undecided 8}
--    The two REAL v4 rows stay live: 1c8f5733cfae:INTERLEAVED:1795185617 (11-20 14:40:17Z) and
--    1c8f5733cfae:INTERLEAVED:1794241793 (11-09 16:29:53Z, v1). retracted_at = now, as E31's retract.sql: each row still
--    judges its whole interval, so a phone on an older build writes nothing back over it.
do $$
declare
  n int;
  now_s bigint := extract(epoch from now())::bigint;
begin
  select count(*) into n from public.data_annotations
   where retracted_at is null and source = 'detector' and detector = 'detectInterleave' and detector_version = 4
     and ((id = '1c8f5733cfae:INTERLEAVED:1794894784' and from_s = 1794894784 and to_s = 1794894877)
       or (id = '1c8f5733ce4a:INTERLEAVED:1794697181' and from_s = 1794697181 and to_s = 1794697262));
  if n <> 2 then raise exception 'E45 interleave retraction: expected 2 live v4 rows, found %', n; end if;

  update public.data_annotations
     set retracted_at = now_s,
         note = coalesce(note || ' | ', '') || 'Retracted 2026-11 (OPEN_WORK E45): one stream - load-edge rows of a parked load flapping at 0.5 A; detectInterleave v5 drops nothing here.'
   where retracted_at is null
     and id in ('1c8f5733cfae:INTERLEAVED:1794894784', '1c8f5733ce4a:INTERLEAVED:1794697181');
  get diagnostics n = row_count;
  if n <> 2 then raise exception 'E45 interleave retraction: updated % rows, expected 2', n; end if;
end $$;
