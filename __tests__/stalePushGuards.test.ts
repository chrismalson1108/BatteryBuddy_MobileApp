/**
 * The server-side guards that stop a stale phone rolling back newer data
 * (supabase/migrations/20261002050000_stale_push_guards.sql, OPEN_WORK Y.6).
 *
 * There is no Postgres in this suite, so the behaviour was proven against the
 * live database in rolled-back probes when the migration was written (the
 * 05:18 incident replayed: guarded keeps 0.30.1, unguarded writes 0.29.1).
 * This test holds the SHAPE, so a later migration that redefines one of these
 * functions or drops a trigger cannot silently re-open the hole: it reads every
 * migration in order and checks the LAST definition of each.
 */
import * as fs from 'fs';
import * as path from 'path';

const DIR = path.join(__dirname, '..', 'supabase', 'migrations');
const all = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
  .map((f) => fs.readFileSync(path.join(DIR, f), 'utf8')).join('\n');

function lastBody(fn: string): string {
  const re = new RegExp(`create or replace function public\\.${fn}\\(\\)[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`, 'gi');
  let m: RegExpExecArray | null; let body = '';
  while ((m = re.exec(all))) body = m[1];
  return body.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').toLowerCase();
}

function lastTriggerExists(name: string, table: string, fn: string): boolean {
  const create = new RegExp(`create trigger ${name}\\s+before update on public\\.${table}\\s+for each row execute function public\\.${fn}\\(\\)`, 'gi');
  const drop = new RegExp(`drop trigger (if exists )?${name} on public\\.${table}`, 'gi');
  const lastCreate = [...all.matchAll(create)].pop()?.index ?? -1;
  // A drop AFTER the last create would remove it (each create is preceded by its own drop).
  const drops = [...all.matchAll(drop)].map((m) => m.index ?? -1);
  return lastCreate >= 0 && !drops.some((d) => d > lastCreate);
}

describe('stale-push guards', () => {
  test('all four triggers are in place, BEFORE UPDATE', () => {
    expect(lastTriggerExists('trg_guard_stale_device', 'devices', 'guard_stale_device_update')).toBe(true);
    expect(lastTriggerExists('trg_guard_stale_vehicle', 'vehicles', 'guard_stale_row_update')).toBe(true);
    expect(lastTriggerExists('trg_guard_stale_battery', 'batteries', 'guard_stale_row_update')).toBe(true);
    expect(lastTriggerExists('trg_guard_alert', 'alerts', 'guard_alert_update')).toBe(true);
  });

  test('devices: an older or missing last_seen_at keeps every observation column', () => {
    const b = lastBody('guard_stale_device_update');
    expect(b).toMatch(/new\.last_seen_at is null or new\.last_seen_at < old\.last_seen_at/);
    // + the two heap figures of 20261124142515 (OPEN_WORK E45 F2): observations like free_heap.
    for (const c of ['firmware', 'hardware', 'last_seen_at', 'clock_epoch_s', 'clock_uptime_ms', 'free_heap', 'last_error_code', 'js_build',
      'largest_free_block', 'min_free_heap'])
      expect(b.replace(/\s+/g, ' ')).toContain(`new.${c} := old.${c}`);
    // Decisions are NOT pinned: a re-pairing or a rename made on another phone still lands.
    for (const c of ['vehicle_id', 'label', 'transport', 'replaced_at']) expect(b).not.toContain(`new.${c} :=`);
  });

  test('vehicles and batteries: an older updated_at leaves the row as it is', () => {
    expect(lastBody('guard_stale_row_update')).toMatch(/if new\.updated_at < old\.updated_at then return old; end if; return new;/);
  });

  test('alerts: never un-acknowledged or un-resolved, the same merge the phone applies', () => {
    const b = lastBody('guard_alert_update');
    expect(b).toContain('new.acknowledged_at := least(old.acknowledged_at, new.acknowledged_at)');
    expect(b).toContain('new.resolved_at := least(old.resolved_at, new.resolved_at)');
    expect(b).toContain('new.snoozed_until := greatest(old.snoozed_until, new.snoozed_until)');
    expect(b).toContain('new.notified_at := coalesce(old.notified_at, new.notified_at)');
    // ...which is the phone's own rule for the cloud copy (SQL_UPSERT_CLOUD).
    const local = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'alertSql.ts'), 'utf8');
    expect(local).toMatch(/acknowledged_at = COALESCE\(MIN\(alerts\.acknowledged_at, excluded\.acknowledged_at\)/);
    expect(local).toMatch(/notified_at\s+= COALESCE\(alerts\.notified_at, excluded\.notified_at\)/);
  });

  test('batteries: a removal is never cleared by an update (20261120150000)', () => {
    expect(lastTriggerExists('trg_keep_battery_removal', 'batteries', 'keep_battery_removal')).toBe(true);
    expect(lastBody('keep_battery_removal')).toContain('new.removed_at := coalesce(new.removed_at, old.removed_at)');
    // It fires after the stale guard (BEFORE triggers run in name order), so a stale copy is reverted whole first.
    expect('trg_guard_stale_battery' < 'trg_keep_battery_removal').toBe(true);
  });

  test('vehicles, devices and batteries: a creation or archive stamp never moves later (E46, 20261202210000)', () => {
    expect(lastTriggerExists('trg_keep_earliest_vehicle_stamps', 'vehicles', 'keep_earliest_vehicle_stamps')).toBe(true);
    expect(lastTriggerExists('trg_keep_earliest_device_created', 'devices', 'keep_earliest_created_at')).toBe(true);
    expect(lastTriggerExists('trg_keep_earliest_battery_created', 'batteries', 'keep_earliest_created_at')).toBe(true);
    const v = lastBody('keep_earliest_vehicle_stamps');
    expect(v).toContain('new.created_at := least(old.created_at, new.created_at)');
    // Archived on both sides: the earliest archive time wins (every rewrite seen stamped a LATER clock).
    expect(v).toMatch(/if old\.archived_at is not null and new\.archived_at is not null then new\.archived_at := least\(old\.archived_at, new\.archived_at\);/);
    // Otherwise the same edit sent again (equal updated_at) cannot archive or unarchive - how a JS 81 phone undid a restore on 12-02.
    expect(v).toMatch(/elsif new\.updated_at = old\.updated_at then new\.archived_at := old\.archived_at;/);
    // Decisions still land: nothing pins the editable fields.
    for (const c of ['name', 'make', 'model', 'year', 'vin', 'plate', 'color', 'deleted_at', 'merged_into', 'updated_at'])
      expect(v).not.toContain(`new.${c} :=`);
    expect(lastBody('keep_earliest_created_at')).toMatch(/^ ?begin new\.created_at := least\(old\.created_at, new\.created_at\); return new; end ?$/);
    // Each fires after its table's stale guard (BEFORE triggers run in name order).
    expect('trg_guard_stale_vehicle' < 'trg_keep_earliest_vehicle_stamps').toBe(true);
    expect('trg_guard_stale_device' < 'trg_keep_earliest_device_created').toBe(true);
    expect('trg_keep_battery_removal' < 'trg_keep_earliest_battery_created').toBe(true);
  });

  test('each E46 stamp rule is defined in exactly one migration (filename order is not apply order)', () => {
    // An older-versioned file that redefines these functions would be applied AFTER 20261202210000 by
    // `db push --include-all`, so lastBody() above (which reads files in filename order) could not see it replace the
    // rule. PR #149 carried such a file (20261202190000) with a weaker body; it must never come back.
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql'));
    for (const fn of ['keep_earliest_vehicle_stamps', 'keep_earliest_created_at', 'keep_battery_removal']) {
      const re = new RegExp(`create or replace function public\\.${fn}\\(\\)`, 'i');
      const defining = files.filter((f) => re.test(fs.readFileSync(path.join(DIR, f), 'utf8')));
      expect({ fn, defining }).toEqual({ fn, defining: [fn === 'keep_battery_removal' ? '20261120150000_battery_removal_sticky.sql' : '20261202210000_e46_keep_earliest_stamps.sql'] });
    }
  });

  test('no guard ever raises - a stale write is merged or ignored, never a failed sync', () => {
    for (const fn of ['guard_stale_device_update', 'guard_stale_row_update', 'guard_alert_update', 'keep_battery_removal', 'keep_earliest_vehicle_stamps', 'keep_earliest_created_at'])
      expect(lastBody(fn)).not.toMatch(/raise/);
  });
});
