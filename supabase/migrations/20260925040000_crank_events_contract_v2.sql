-- The nine contract-v2 crank columns the app has been pushing to a table that
-- never had them.
--
-- BLE contract v2 widened a crank record from 44 bytes to 64, adding the peak
-- charge voltage and current, the current AT the voltage minimum, and four
-- phase times. src/db/schema.ts added all nine to the phone. sync.ts began
-- pushing all nine to Postgres. No migration ever added them here, so every
-- crank upsert was refused with
--
--   Could not find the 'bucket_ms' column of 'crank_events' in the schema cache
--
-- and because that error surfaced from inside the per-vehicle loop it was
-- reported once and swallowed: the fleet synced, the cranks never did.
--
-- ⚠️ bucket_ms IS FRACTIONAL AND MUST NOT BE AN INTEGER. The phone declares it
-- `INTEGER` and gets away with it because SQLite has type AFFINITY rather than
-- types - it quietly stores 0.256 in an INTEGER column. Postgres does not. The
-- wire value is a byte in units of 64 microseconds, decoded as
-- (byte * 64) / 1000 ms, so the real figures are 0.256 ms at one sample per
-- bucket and 0.064 ms at the finest. Declared int, every one of them would
-- round to 0 - and bucket_ms is the spacing that places every waveform point in
-- time, so a zero does not corrupt the trace visibly, it collapses it onto the
-- trigger instant.
--
-- All nullable, no defaults, deliberately: a v1 device sends none of them, and
-- 0 A of peak charge and 0 ms to the minimum are both real readings. A default
-- would fabricate measurements that look exactly like recorded ones.

alter table public.crank_events
  add column if not exists bucket_ms    double precision,
  add column if not exists pre_points   int,
  add column if not exists v_max        double precision,
  add column if not exists i_max        double precision,
  add column if not exists i_at_vmin    double precision,
  add column if not exists t_vmin_ms    int,
  add column if not exists t_ipeak_ms   int,
  add column if not exists t_recover_ms int,
  add column if not exists t_catch_ms   int;

comment on column public.crank_events.bucket_ms is
  'Milliseconds per waveform bucket. FRACTIONAL (0.256 at 1 sample/bucket) - never an integer type.';
comment on column public.crank_events.i_at_vmin is
  'Current at the instant of minimum voltage - the pair Rint is derived from, as opposed to i_peak which may occur earlier.';
