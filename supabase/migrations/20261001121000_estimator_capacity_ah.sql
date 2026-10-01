-- Three facts firmware 0.28.0 puts in RawState's spare bytes, so a recorded
-- estimate can be re-derived and a heap leak can be seen from the cloud.
--
-- ⚠️ capacity_ah IS THE DENOMINATOR OF EVERY STATE OF CHARGE ON THE ROW. The
-- board's coulomb counter used to scale by CCA alone; from 0.28 it uses the
-- commissioned Ah, falling back to CCA/10. trip_chg_as and park_as are in
-- amp-seconds, so without the capacity in use they cannot be turned back into a
-- percentage by anyone later - which is the reason estimator_state exists.
--
-- ⚠️ park_rest_as CHANGED MEANING AT 0.28, AND THE ROW SAYS WHICH ONE IT IS.
-- Before 0.28 the board summed only discharge passes while quiescent, so zero-
-- mean sensor noise (about 81 mA measured) rectified into a fake draw of tens of
-- mA. From 0.28 it is the signed net integral. RawState byte 2 bit 1 announces
-- it; park_rest_net carries that bit. NULL = an older board = rectified = an
-- upper bound, never evidence of a high draw. FALSE (byte 2 non-zero, bit 1
-- clear) means the same; 0.28 never sends it, but only TRUE is the net figure.
--
-- RawState flags (byte 2) are deliberately NOT a cloud column: the app keeps
-- them locally and pushes only park_rest_net, the one bit an analysis needs.
--
-- DEPLOY ORDER: apply before installing build 38. The app pushes each key only
-- when it is non-null, i.e. only from a 0.28 board, so build 38 keeps syncing a
-- 0.22-0.27 board against today's schema; a 0.28 board's estimator rows are
-- refused until this is applied (they stay on the phone and go up afterwards).

alter table public.estimator_state add column if not exists capacity_ah integer;
alter table public.estimator_state add column if not exists park_rest_net boolean;
alter table public.estimator_state add column if not exists min_free_heap bigint;

comment on column public.estimator_state.capacity_ah is
  'Ah the board coulomb counter was scaling by when this row was read: the commissioned rated Ah, else rated CCA / 10 (RawState bytes 73-74, firmware >= 0.28.0). NULL = not reported (older firmware sends 0). Percent = As / (36 * capacity_ah).';
comment on column public.estimator_state.park_rest_net is
  'RawState byte 2 bit 1. TRUE = park_rest_as is the signed NET quiescent integral (firmware >= 0.28.0). NULL or FALSE = discharge passes only (NULL: older firmware; FALSE: bit 1 clear in a non-zero byte 2), so park_rest_as is rectified and an upper bound inflated by sensor noise.';
comment on column public.estimator_state.min_free_heap is
  'esp_get_minimum_free_heap_size() since boot (RawState bytes 100-103, firmware >= 0.28.0). NULL = not reported. A value falling across reads within one boot is a leak.';
comment on column public.estimator_state.park_rest_as is
  'Amp-seconds during genuinely quiescent passes, negative = out of the battery. The parasitic-draw figure. Meaning depends on park_rest_net: TRUE = signed net integral; NULL or FALSE = discharge passes only (rectified upper bound; NULL is firmware before 0.28.0).';
