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
    // + the two heap figures of 20261120120000 (OPEN_WORK E45 F2): observations like free_heap.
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

  test('no guard ever raises - a stale write is merged or ignored, never a failed sync', () => {
    for (const fn of ['guard_stale_device_update', 'guard_stale_row_update', 'guard_alert_update'])
      expect(lastBody(fn)).not.toMatch(/raise/);
  });
});
