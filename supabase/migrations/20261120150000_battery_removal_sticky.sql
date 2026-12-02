-- E45 (A2), review R-A2 should-fix 7: a battery's removal is never undone by a push.
--
-- Written for the E45 batch; Chris declined it on 2026-11-24 and approved it on 2026-12-02 (E46). Applied with
-- `supabase db push` on 2026-12-02 (docs/SUPABASE.md).
--
-- Why: until E45 the app's createBattery wrote removed_at NULL for every battery a cloud pull created, and stamped
-- it with the pulling phone's clock. A phone that pulled a battery AFTER it was retired therefore holds it as fitted
-- with a NEWER updated_at than the mirror's, and every launch pushes every battery row (sync.ts changedRows is per
-- process): guard_stale_row_update (20261002050000) lets that newer copy through, removed_at goes back to NULL in the
-- mirror, and every phone then loses the vehicle's attribution boundary (db attributionStart), regressing W1-075
-- through an unbounded adoptOrphanCranks and E45's time attribution and charge boundary with it. Nothing in the app
-- un-removes a battery, so a NULL never overwrites a removal. The app's pull keeps a local removal the same way.
create or replace function public.keep_battery_removal()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.removed_at := coalesce(new.removed_at, old.removed_at);
  return new;
end
$$;

comment on function public.keep_battery_removal() is
  'BEFORE UPDATE on batteries: removed_at, once set, is never cleared by a push (a NULL keeps the stored value). E45, 20261120150000.';

-- Fires after trg_guard_stale_battery (BEFORE triggers run in name order), so a stale copy is first reverted whole.
drop trigger if exists trg_keep_battery_removal on public.batteries;
create trigger trg_keep_battery_removal
  before update on public.batteries
  for each row execute function public.keep_battery_removal();
