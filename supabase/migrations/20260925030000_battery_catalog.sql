-- A barcode→specification cache that is SHARED, and deliberately not owned.
--
-- Every other table here is owner-scoped: your vehicles, your cranks, your
-- readings. This one is the opposite on purpose. A barcode identifies a
-- PRODUCT, not a person — "group 65, 750 CCA, AGM" is a fact about a part
-- number that is printed on ten thousand identical labels. Scoping it per user
-- would mean each tester pays the lookup cost for the same battery and the
-- second phone learns nothing from the first.
--
-- ⚠️ THE RATE LIMIT IS WHY THIS EXISTS AT ALL, NOT AN OPTIMISATION. The public
-- UPC endpoint allows on the order of six requests per thirty seconds. Without
-- a shared cache, a user re-opening the commissioning screen a few times would
-- exhaust it and the lookup would simply stop working, intermittently, in a way
-- that looks like the feature being broken rather than throttled.
--
-- ⚠️ APPEND-ONLY, FIRST WRITER WINS. There is no update policy and no delete
-- policy. Any signed-in user may add a barcode nobody has looked up yet, and
-- nobody can rewrite one that is already there — so a wrong entry cannot be
-- introduced by overwriting a right one, and the blast radius of a bad actor is
-- bounded to barcodes that were never in the table. The alternative (letting
-- the newest write win) would let one account silently rewrite the specs every
-- other account reads.

create table if not exists public.battery_catalog (
  barcode      text primary key,
  brand        text,
  title        text,
  group_size   text,
  rated_cca    int,
  rated_ah     int,
  reserve_min  int,
  chemistry    smallint,
  -- 'upc' = parsed from a retail listing, 'user' = typed by a person who had
  -- the battery in their hands. The second is better evidence and the UI says so.
  source       text not null default 'upc' check (source in ('upc', 'user')),
  -- ⚠️ A MISS IS A RESULT WORTH CACHING. Most barcodes are not batteries, and
  -- without recording that, every scan of the same faucet re-spends a request
  -- from a six-per-thirty-seconds budget. A row with every spec null and
  -- found_specs false is the cached negative.
  found_specs  boolean not null default false,
  fetched_at   timestamptz not null default now()
);

comment on table public.battery_catalog is
  'Shared barcode -> battery specification cache. Not owner-scoped: a barcode identifies a product, not a person. Append-only; first writer wins.';

alter table public.battery_catalog enable row level security;

-- Readable by anyone signed in: that is the entire point.
drop policy if exists battery_catalog_read on public.battery_catalog;
create policy battery_catalog_read on public.battery_catalog
  for select to authenticated using (true);

-- Insert only. No update, no delete — see the append-only note above.
drop policy if exists battery_catalog_insert on public.battery_catalog;
create policy battery_catalog_insert on public.battery_catalog
  for insert to authenticated with check (true);

create index if not exists idx_battery_catalog_group
  on public.battery_catalog(group_size) where group_size is not null;
