-- The accuracy batch's schema (plan docs/PLAN_ACCURACY_2026-10-20.md section 4.4,
-- package B1.3). The local half is src/db/schema.ts v22.
--
-- ADDITIVE ONLY. Two new tables and nullable columns. Nothing is backfilled,
-- no stored value is rewritten, nothing is dropped. Every new column is NULL
-- for every existing row, and NULL means "not reported / not known" - never 0
-- or false. Pushed by Chris at release (plan section 11, step 1), BEFORE the
-- app OTA that writes these columns. The app probes for data_annotations
-- (src/lib/sync.ts accuracySchemaPresent) and keeps working against the
-- schema without this file until it is applied.
--
-- !! NO DELETE POLICY ON EITHER NEW TABLE, AND DELETE IS REVOKED. An
-- annotation that turns out wrong is RETRACTED (retracted_at), so the record
-- of what was believed, and when, survives; a temperature reference is
-- corrected in place. RLS with no delete policy already refuses every DELETE
-- from the API roles; the revoke makes that explicit.

-- ---------------------------------------------------------------------------
-- (1) data_annotations - "these rows are not good for that purpose"
-- ---------------------------------------------------------------------------
-- One store of exclusions shared by every algorithm, the export and the
-- analyses (src/domain/dataQuality.ts). Seven fault classes and the 10-18
-- ground test were stored nowhere, so every analysis re-derived its own
-- exclusions and no two backtests dropped the same rows.
create table if not exists public.data_annotations (
  owner_id         uuid        not null references auth.users(id) on delete cascade,
  id               text        not null,
  device_id        text        not null,
  kind             text        not null,
  from_s           bigint      not null,
  to_s             bigint,
  source           text        not null check (source in ('detector', 'owner', 'analysis')),
  detector         text,
  detector_version integer,
  params           jsonb,
  note             text,
  retracted_at     bigint,
  created_at       bigint      not null,
  updated_at       bigint      not null,
  synced_at        timestamptz not null default now(),
  changed_at       timestamptz not null default now(),
  primary key (owner_id, id),
  check (to_s is null or to_s >= from_s),
  -- B4.6: a writer outside the app's dq runner (src/domain/dataQuality.ts
  -- DQ_SCOPED_WRITERS) keeps its own id namespace, suffixed with its detector
  -- name, so two judgements of one second (a crank refusal and a temperature
  -- spike) are two rows and retracting one never retracts the other.
  -- 'detector is not null' keeps the second disjunct false (not NULL, which a
  -- CHECK would accept) for a detector row with no detector name.
  check (id = device_id || ':' || kind || ':' || from_s::text
         or (source = 'detector' and detector is not null and detector in ('markCrankContext')
             and id = device_id || ':' || kind || ':' || from_s::text || ':' || detector))
);

comment on table public.data_annotations is
  'Data-quality annotations: an interval (or point) of one board''s rows and the purposes it excludes them from (src/domain/dataQuality.ts DQ_POLICY). Rows are never deleted - an annotation is retracted (retracted_at). Owner-scoped. 20261021000000.';
comment on column public.data_annotations.id is
  'Deterministic: device_id || '':'' || kind || '':'' || from_s, so a detector that runs twice writes one row. A scoped writer (detector markCrankContext) appends '':'' || detector, so its row never shares an id with the dq detectors'' row of the same kind and second.';
comment on column public.data_annotations.kind is
  'TEMP_FROZEN, TEMP_INVALID, RAIL, CLOCK_SHIFTED, BOOT_BURST, INTERLEAVED, BENCH, MULTISTREAM_WINDOW, GROUND_TEST, INSTALL_CHANGE, TEMP_STUCK_REPORTED, TEMP_ABSENT, EARLY_FW_ERA, CLOCK_UNRELIABLE, CALIBRATION_CHANGE, CAPTURE_CHANGE. Not CHECKed, so a kind added by a later app build is stored rather than refused; the app ignores kinds it does not know.';
comment on column public.data_annotations.from_s is
  'Start, epoch seconds on the BOARD clock - the same clock as samples.epoch_s and crank_events.epoch_s.';
comment on column public.data_annotations.to_s is
  'End, inclusive, board epoch seconds. NULL = still open: the fault is assumed to continue until rows show it over.';
comment on column public.data_annotations.source is
  'detector (the app found it), owner (entered by the owner), analysis (seeded from a reviewed analysis). A row is only ever updated by its own source.';
comment on column public.data_annotations.detector_version is
  'detector rows: the version of the detector that wrote it. analysis rows: the KNOWN_ANNOTATIONS_VERSION that wrote it, so a later app version corrects only rows an older version seeded. owner rows: NULL.';
comment on column public.data_annotations.params is
  'Evidence and parameters, e.g. CLOCK_SHIFTED {"offset_s": 261}: true time = board time + offset_s.';
comment on column public.data_annotations.retracted_at is
  'Epoch seconds the annotation was withdrawn. A retracted annotation excludes nothing and is kept. Never cleared once set.';
comment on column public.data_annotations.synced_at is
  'When the row was first mirrored (insert only).';
comment on column public.data_annotations.changed_at is
  'Server time of the last insert or effective update (set by guard_annotation_update). The app pulls past it, so a retraction or an extended interval reaches every phone.';

-- A stale or foreign write must not roll an annotation back. The same rules
-- the app applies when it pulls (src/db insertPulledAnnotations):
--  * a row is only updated by its own source - a detector never rewrites an
--    owner's or an analyst's entry;
--  * an older updated_at leaves the row as it is;
--  * except that an 'analysis' row is ordered by its seed version
--    (detector_version) first: a lower version never replaces a higher one,
--    and a higher one replaces a lower one whatever the timestamps. Seeds are
--    stamped when written, so a phone still on an older seed version would
--    otherwise roll a correction back for every phone;
--  * retracted_at keeps the earliest stamp and is never cleared;
--  * the identity columns never change.
-- Nothing here raises: a stale write is merged or ignored, never refused, so no
-- phone's sync fails because another phone got there first.
create or replace function public.guard_annotation_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- The CASE is parenthesised: PL/pgSQL ends an IF condition at the first
  -- THEN it meets, so a bare CASE ... THEN inside it is a syntax error (as
  -- first written it failed with "syntax error at end of input"; the version
  -- applied to production on 2026-10-22 carries these parentheses).
  if new.source is distinct from old.source
     or (case when old.source = 'analysis'
                  and coalesce(new.detector_version, 0) <> coalesce(old.detector_version, 0)
             then coalesce(new.detector_version, 0) < coalesce(old.detector_version, 0)
             else new.updated_at < old.updated_at end) then
    new.to_s             := old.to_s;
    new.source           := old.source;
    new.detector         := old.detector;
    new.detector_version := old.detector_version;
    new.params           := old.params;
    new.note             := old.note;
    new.updated_at       := old.updated_at;
  end if;
  new.device_id    := old.device_id;
  new.kind         := old.kind;
  new.from_s       := old.from_s;
  new.created_at   := old.created_at;
  new.synced_at    := old.synced_at;
  new.retracted_at := least(old.retracted_at, new.retracted_at);
  if (new.to_s, new.detector, new.detector_version, new.params, new.note, new.retracted_at, new.updated_at)
     is distinct from
     (old.to_s, old.detector, old.detector_version, old.params, old.note, old.retracted_at, old.updated_at) then
    new.changed_at := now();
  else
    new.changed_at := old.changed_at;
  end if;
  return new;
end
$$;

comment on function public.guard_annotation_update() is
  'BEFORE UPDATE on data_annotations: only the same source updates a row, an older updated_at is ignored (for analysis rows a different detector_version decides first: lower never replaces higher), retracted_at keeps the earliest stamp and is never cleared, identity columns are fixed, changed_at moves only on an effective change. 20261021000000.';

drop trigger if exists trg_guard_annotation on public.data_annotations;
create trigger trg_guard_annotation
  before update on public.data_annotations
  for each row execute function public.guard_annotation_update();

alter table public.data_annotations enable row level security;

drop policy if exists data_annotations_select on public.data_annotations;
create policy data_annotations_select on public.data_annotations
  for select to authenticated
  using (owner_id = auth.uid());

drop policy if exists data_annotations_insert on public.data_annotations;
create policy data_annotations_insert on public.data_annotations
  for insert to authenticated
  with check (owner_id = auth.uid());

drop policy if exists data_annotations_update on public.data_annotations;
create policy data_annotations_update on public.data_annotations
  for update to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

revoke delete on public.data_annotations from anon, authenticated;

create index if not exists idx_data_annotations_device
  on public.data_annotations (owner_id, device_id, from_s);
create index if not exists idx_data_annotations_changed
  on public.data_annotations (owner_id, changed_at);

-- ---------------------------------------------------------------------------
-- (2) temp_references - a battery-case temperature taken by hand
-- ---------------------------------------------------------------------------
create table if not exists public.temp_references (
  owner_id  uuid             not null references auth.users(id) on delete cascade,
  device_id text             not null,
  epoch_s   bigint           not null,
  case_c    double precision not null,
  method    text,
  note      text,
  updated_at bigint          not null,
  synced_at timestamptz      not null default now(),
  changed_at timestamptz     not null default now(),
  primary key (owner_id, device_id, epoch_s)
);

comment on table public.temp_references is
  'Battery-case temperatures measured by hand (Diagnostics), against which the board temperature''s lag is checked. Owner-scoped. Corrected in place, never deleted. 20261021000000.';
comment on column public.temp_references.epoch_s is
  'When the reference was taken, epoch seconds on the PHONE clock.';
comment on column public.temp_references.case_c is
  'Battery case temperature, degrees C.';
comment on column public.temp_references.method is
  'How it was measured (e.g. ir-thermometer, probe). NULL = not said.';
comment on column public.temp_references.updated_at is
  'When this value was last written, epoch seconds on the writing phone. Last write wins: guard_temp_reference_update keeps the row with the newer stamp, so a phone re-sending a stale copy cannot undo a correction made on another.';
comment on column public.temp_references.synced_at is
  'When the row was first mirrored (insert only).';
comment on column public.temp_references.changed_at is
  'Server time of the last insert or effective update (set by guard_temp_reference_update). The app pulls past it, so a correction reaches every phone.';

-- A stale write must not roll a correction back: an older updated_at leaves
-- the row as it is. Nothing raises, so no phone's sync fails because another
-- phone wrote first.
create or replace function public.guard_temp_reference_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.updated_at < old.updated_at then
    new.case_c     := old.case_c;
    new.method     := old.method;
    new.note       := old.note;
    new.updated_at := old.updated_at;
  end if;
  new.device_id := old.device_id;
  new.epoch_s   := old.epoch_s;
  new.synced_at := old.synced_at;
  if (new.case_c, new.method, new.note, new.updated_at)
     is distinct from
     (old.case_c, old.method, old.note, old.updated_at) then
    new.changed_at := now();
  else
    new.changed_at := old.changed_at;
  end if;
  return new;
end
$$;

comment on function public.guard_temp_reference_update() is
  'BEFORE UPDATE on temp_references: an older updated_at is ignored (last write wins), identity columns are fixed, changed_at moves only on an effective change. 20261021000000.';

drop trigger if exists trg_guard_temp_reference on public.temp_references;
create trigger trg_guard_temp_reference
  before update on public.temp_references
  for each row execute function public.guard_temp_reference_update();

alter table public.temp_references enable row level security;

drop policy if exists temp_references_select on public.temp_references;
create policy temp_references_select on public.temp_references
  for select to authenticated
  using (owner_id = auth.uid());

drop policy if exists temp_references_insert on public.temp_references;
create policy temp_references_insert on public.temp_references
  for insert to authenticated
  with check (owner_id = auth.uid());

drop policy if exists temp_references_update on public.temp_references;
create policy temp_references_update on public.temp_references
  for update to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

revoke delete on public.temp_references from anon, authenticated;

create index if not exists idx_temp_references_changed
  on public.temp_references (owner_id, changed_at);

-- ---------------------------------------------------------------------------
-- (3) Columns on existing tables. All nullable, no default.
-- ---------------------------------------------------------------------------
alter table public.crank_events add column if not exists capture_rev integer;
alter table public.crank_events add column if not exists capture_rev_source text;
alter table public.crank_events
  add constraint crank_events_capture_rev_range check (capture_rev is null or capture_rev between 0 and 15) not valid;
alter table public.crank_events validate constraint crank_events_capture_rev_range;
alter table public.crank_events
  add constraint crank_events_capture_rev_source_check check (capture_rev_source is null or capture_rev_source in ('record', 'timeline')) not valid;
alter table public.crank_events validate constraint crank_events_capture_rev_source_check;

comment on column public.crank_events.capture_rev is
  'Capture revision of the crank (plan 4.3): 1 before 0.29.0, 2 for 0.29.0-0.30.x, 3 for 0.31.0-0.33.x, 4 from 0.34.0. Resistances from different revisions are not pooled without a check. NULL = not known (an unstamped record inside an OTA ambiguity window).';
comment on column public.crank_events.capture_rev_source is
  'record = the crank flags carried CAPTURE_REV (firmware 0.34.0+); timeline = inferred from the firmware history. NULL with capture_rev NULL.';

alter table public.ocv_readings add column if not exists soc_method text;
alter table public.ocv_readings add column if not exists firmware text;

comment on column public.ocv_readings.soc_method is
  'Which OCV -> SoC curve produced soc (bci-v1 from 2026-10-01). soc is never recomputed, so it says how it was made. NULL = written before the column was mirrored.';
comment on column public.ocv_readings.firmware is
  'Firmware the phone had recorded for the board when the reading was written. NULL = not known.';

alter table public.estimator_state add column if not exists flags integer;
alter table public.estimator_state add column if not exists anchor_byte integer;
alter table public.estimator_state add column if not exists firmware text;
alter table public.estimator_state
  add constraint estimator_state_anchor_byte_range check (anchor_byte is null or anchor_byte between 0 and 255) not valid;
alter table public.estimator_state validate constraint estimator_state_anchor_byte_range;

comment on column public.estimator_state.flags is
  'RawState byte 2 as the board sent it (bit0 ESTIMATORS_RAN, bit1 PARK_REST_IS_NET from 0.28.0, bit2 STORE_HEALTH from 0.30.0, bit3 RIN_JUMP from 0.31.0, bit4 TEMP_STUCK from 0.33.0, bit5 OCV_UNANCHORED and bit6 CURRENT_REFUSED from 0.34.0). A bit is meaningful only on the firmware that reports it. NULL = not reported.';
comment on column public.estimator_state.anchor_byte is
  'RawState byte 1 as decoded: 0 or 1 before firmware 0.34.0; from 0.34.0 anchored | kind << 1 | age code << 2 (kind 1 = 12-hour TrueRested; age code 1-31 = at most N h, 32-62 = at most 31 + 4(N - 31) h, 63 = 155 h or more / unknown). NULL = not decoded.';
comment on column public.estimator_state.firmware is
  'Firmware the phone had recorded for the board when it read this row. NULL = not known.';

alter table public.device_calibration add column if not exists itc_counts_per_c double precision;
alter table public.device_calibration add column if not exists shunt_verified boolean;
alter table public.device_calibration add column if not exists zero_forced boolean;
alter table public.device_calibration add column if not exists self_current_set boolean;

comment on column public.device_calibration.itc_counts_per_c is
  'Current-offset temperature coefficient in ADC counts per degree C (Config bytes 36-37, int16 in 0.1 count/C, firmware 0.34.0+ with ITC_REPORTED). NULL = not reported, never 0.';
comment on column public.device_calibration.shunt_verified is
  'The shunt value was checked against a reference (cal shunt <ohm> --ref; Config byte 28 bit 3, 0.34.0+). NULL = not reported.';
comment on column public.device_calibration.zero_forced is
  'The zero was forced outside the normal guard (Config byte 28 bit 4, 0.34.0+). NULL = not reported.';
comment on column public.device_calibration.self_current_set is
  'The board''s own supply current has been measured and set (Config byte 28 bit 5, 0.34.0+). NULL = not reported.';

alter table public.batteries add column if not exists rated_cca_source text;
alter table public.batteries add column if not exists rating_standard text;
alter table public.batteries
  add constraint batteries_rated_cca_source_check check (rated_cca_source is null or rated_cca_source in ('label', 'user', 'catalog-midpoint', 'barcode-title')) not valid;
alter table public.batteries validate constraint batteries_rated_cca_source_check;
alter table public.batteries
  add constraint batteries_rating_standard_check check (rating_standard is null or rating_standard in ('SAE', 'EN', 'DIN', 'JIS')) not valid;
alter table public.batteries validate constraint batteries_rating_standard_check;

comment on column public.batteries.rated_cca_source is
  'Where rated_cca came from: label (typed off the battery label), user, catalog-midpoint (the middle of a catalogue range - carries a rating band), barcode-title. NULL = not recorded.';
comment on column public.batteries.rating_standard is
  'Cold-cranking rating standard of rated_cca: SAE, EN, DIN or JIS. They are not interchangeable. NULL = not recorded.';
