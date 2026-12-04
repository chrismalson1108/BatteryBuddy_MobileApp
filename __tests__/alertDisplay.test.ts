/**
 * E46 spec A.8.7 / B.5: how an alert reads at Glance - the severity words, the headline, "What to do", the grouping and
 * the attention counts.
 *
 * ⚠️ COLLAPSING KEEPS THE MOST SEVERE ROW. Rows of one vehicle and kind collapse into one card; a newer warn must never
 * hide an older critical of the same kind.
 */
import * as fs from 'fs';
import * as path from 'path';

import type { AlertKind } from '../src/domain/alerts';
import type { StatusAlert } from '../src/domain/batteryStatus';
import {
  alertHeadline, attentionCounts, groupAlerts, OTHER_VEHICLES, SEVERITY_WORDS, severityTone, WHAT_TO_DO, WHAT_TO_DO_FALLBACK, whatToDo,
} from '../src/ui/alertDisplay';

const NOW = 1796234983;

/** Every AlertKind, read from the union in src/domain/alerts.ts, so the totality check cannot go stale. */
const KINDS: string[] = (() => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'domain', 'alerts.ts'), 'utf8');
  const m = /export type AlertKind =([\s\S]*?);/.exec(src);
  return [...(m?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
})();

/** Every title the domain's alert pass can write. */
const DOMAIN_TITLES: string[] = (() => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'domain', 'alerts.ts'), 'utf8');
  const out = new Set<string>();
  for (const m of src.matchAll(/`\$\{v\}: ([^`]+)`/g)) out.add(m[1].replace(/\$\{[^}]+\}/g, '3'));
  for (const m of src.matchAll(/v \+ ': ([^']+)'/g)) out.add(m[1]);
  for (const m of src.matchAll(/title: '([^']+)'/g)) out.add(m[1]);
  return [...out];
})();

let seq = 0;
type Row = StatusAlert & { id: string; body: string | null };
function row(over: Partial<Row> = {}): Row {
  seq += 1;
  return {
    id: `a${seq}`, body: 'body', vehicle_id: 'v1', kind: 'soh_watch', severity: 'warn', title: 'Luke v2.2: battery is weakening',
    created_at: NOW - seq * 100, acknowledged_at: null, snoozed_until: null, resolved_at: null, ...over,
  };
}

describe('severity', () => {
  it('words and tones', () => {
    expect(SEVERITY_WORDS).toEqual({ critical: 'Needs attention', warn: 'Check soon', info: 'Note' });
    expect(severityTone('critical')).toBe('bad');
    expect(severityTone('warn')).toBe('watch');
    expect(severityTone('info')).toBe('neutral');
  });
});

describe('alertHeadline', () => {
  it('soh_watch reads "Battery is wearing" (one word per concept); others lose the vehicle prefix and are capitalised', () => {
    expect(alertHeadline({ kind: 'soh_watch', title: 'Luke v2.2: battery is weakening' }, 'Luke v2.2')).toBe('Battery is wearing');
    expect(alertHeadline({ kind: 'no_start', title: 'Luke v2.2: failed to start' }, 'Luke v2.2')).toBe('Failed to start');
    // A vehicle renamed since the alert: any short prefix before ": ".
    expect(alertHeadline({ kind: 'no_start', title: 'Old name: failed to start' }, 'Luke v2.2')).toBe('Failed to start');
    expect(alertHeadline({ kind: 'agm_undercharge', title: 'AGM battery not reaching full charge' }, 'Silverback Corolla')).toBe('AGM battery not reaching full charge');
    expect(alertHeadline({ kind: 'soc_low', title: 'Luke v2.2: battery is low' }, null)).toBe('Battery is low');
    // A name with a colon in it still strips as the name.
    expect(alertHeadline({ kind: 'soc_low', title: 'Car: two: battery is low' }, 'Car: two')).toBe('Battery is low');
  });

  it('the one title that names a line is coarsened to the label\'s Glance words', () => {
    expect(alertHeadline({ kind: 'soh_replace', title: 'Luke v2.2: battery is at the replace threshold' }, 'Luke v2.2')).toBe('Battery may need replacing');
  });

  it('no headline from any domain title says "will", "watch line", "replace line" or "threshold"', () => {
    expect(DOMAIN_TITLES.length).toBeGreaterThan(20);
    for (const title of DOMAIN_TITLES) {
      for (const kind of KINDS) {
        const h = alertHeadline({ kind, title: `Luke v2.2: ${title}` }, 'Luke v2.2');
        expect([title, h]).not.toEqual([title, expect.stringMatching(/\bwill\b|watch line|replace line|threshold/i)]);
        expect(h[0]).toBe(h[0].toUpperCase());
      }
    }
  });
});

describe('WHAT_TO_DO', () => {
  it('is total over AlertKind (every kind in the union has a line)', () => {
    expect(KINDS.length).toBe(18);
    expect(Object.keys(WHAT_TO_DO).sort()).toEqual([...KINDS].sort());
    for (const k of KINDS) expect(whatToDo(k)).toBe(WHAT_TO_DO[k as AlertKind]);
  });

  it('the exact A.8.7 lines', () => {
    expect(WHAT_TO_DO).toEqual({
      soh_replace: 'Have the battery tested, and plan to replace it.',
      soh_watch: 'No action needed yet. Health is re-measured at engine starts that can be measured cleanly.',
      parasitic_drain: 'Something may be drawing power while the car is parked. Check lights, chargers and accessories.',
      rin_jump: 'Check that the battery terminals are clean and tight, and watch the next few starts.',
      crank_weak: 'Watch the next few starts. If starting gets harder, have the battery tested.',
      no_start: 'If the car won\'t start, the battery may need charging or testing.',
      alternator_low: 'Have the charging system checked soon.',
      alternator_fault: 'Have the charging system checked soon.',
      alternator_high: 'Have the charging system checked. Too high a voltage can damage the battery.',
      device_silent: 'Check that the monitor is still connected and the car has been used.',
      sensor_fault: 'This is about the monitor, not the battery. See Details.',
      temp_sensor_fault: 'This is about the monitor, not the battery. See Details.',
      device_unstable: 'This is about the monitor, not the battery. See Details.',
      soc_low: 'Drive for half an hour or more, or put it on a charger.',
      soc_critical: 'Charge it soon, with a long drive or a charger.',
      agm_undercharge: 'Your car may not be fully charging this AGM battery. A full charge on a charger set to AGM is the way to check.',
      temperature_extreme: 'This is the monitor\'s own temperature, which runs a few degrees warmer than the air around it. It is not the battery\'s.',
      battery_age: 'Batteries are usually replaced every 3 to 5 years. Its health readings say more than its age.',
    });
  });

  it('advice only: no line promises an outcome ("will") or states a measurement (a figure with a unit)', () => {
    for (const line of Object.values(WHAT_TO_DO)) {
      expect(line).not.toMatch(/\bwill\b/i);
      expect(line).not.toMatch(/\d\s*(%|V\b|A\b|mA|mΩ|°)/);
    }
  });

  it('an unknown kind has no line; the card says the fallback', () => {
    expect(whatToDo('a_kind_from_the_future')).toBeNull();
    expect(whatToDo('toString')).toBeNull();
    expect(WHAT_TO_DO_FALLBACK).toBe('Open Details for what this means.');
  });
});

describe('groupAlerts', () => {
  const fleet = [{ vehicle: { id: 'v1', name: 'Luke v2.2' } }, { vehicle: { id: 'v2', name: 'Silverback Corolla' } }];

  it('groups in fleet order; within a group most severe, then newest', () => {
    const a = row({ vehicle_id: 'v2', kind: 'agm_undercharge', severity: 'info', created_at: NOW - 10 });
    const b = row({ vehicle_id: 'v1', kind: 'soh_watch', severity: 'warn', created_at: NOW - 5 });
    const c = row({ vehicle_id: 'v1', kind: 'no_start', severity: 'critical', created_at: NOW - 500 });
    const d = row({ vehicle_id: 'v1', kind: 'battery_age', severity: 'info', created_at: NOW - 1 });
    const g = groupAlerts([a, b, c, d], fleet);
    expect(g.map((x) => [x.vehicleId, x.name, x.worst])).toEqual([['v1', 'Luke v2.2', 'critical'], ['v2', 'Silverback Corolla', 'info']]);
    expect(g[0].items.map((i) => i.row.id)).toEqual([c.id, b.id, d.id]);
  });

  it('collapse keeps the MOST SEVERE row of a vehicle and kind, then the newest, and counts the rest', () => {
    const oldCritical = row({ kind: 'parasitic_drain', severity: 'critical', created_at: NOW - 9000 });
    const newWarn = row({ kind: 'parasitic_drain', severity: 'warn', created_at: NOW - 10 });
    const newerWarn = row({ kind: 'parasitic_drain', severity: 'warn', created_at: NOW - 5 });
    const g = groupAlerts([newWarn, oldCritical, newerWarn], fleet);
    expect(g).toHaveLength(1);
    expect(g[0].items).toEqual([{ row: oldCritical, earlier: 2 }]);
    const two = groupAlerts([row({ kind: 'soh_watch', created_at: NOW - 50 }), row({ kind: 'soh_watch', created_at: NOW - 1 })], fleet);
    expect(two[0].items[0].row.created_at).toBe(NOW - 1);
    expect(two[0].items[0].earlier).toBe(1);
  });

  it('rows whose vehicle is not in the fleet go to a last "Other vehicles" group with its worst severity', () => {
    const gone = row({ vehicle_id: 'archived', severity: 'critical', kind: 'no_start' });
    const none = row({ vehicle_id: null, severity: 'info', kind: 'battery_age' });
    const mine = row({ vehicle_id: 'v1', severity: 'info', kind: 'battery_age' });
    const g = groupAlerts([gone, none, mine], fleet);
    expect(g.map((x) => [x.vehicleId, x.name, x.worst])).toEqual([['v1', 'Luke v2.2', 'info'], [null, OTHER_VEHICLES, 'critical']]);
    expect(OTHER_VEHICLES).toBe('Other vehicles');
    expect(g[1].items.map((i) => i.row.id)).toEqual([gone.id, none.id]);
    expect(groupAlerts([], fleet)).toEqual([]);
  });
});

describe('attentionCounts', () => {
  const fleet = [{ vehicle: { id: 'v1' } }, { vehicle: { id: 'v2' } }];
  it('counts open warn and critical rows of vehicles in the fleet only; info rows never count', () => {
    const rows: StatusAlert[] = [
      row({ vehicle_id: 'v1', severity: 'critical' }),
      row({ vehicle_id: 'v1', severity: 'warn' }),
      row({ vehicle_id: 'v2', severity: 'warn' }),
      row({ vehicle_id: 'v2', severity: 'info' }),
      row({ vehicle_id: 'gone', severity: 'critical' }),
      row({ vehicle_id: null, severity: 'warn' }),
      row({ vehicle_id: 'v2', severity: 'critical', acknowledged_at: NOW - 1 }),
      row({ vehicle_id: 'v2', severity: 'critical', resolved_at: NOW - 1 }),
      row({ vehicle_id: 'v2', severity: 'critical', snoozed_until: NOW + 60 }),
    ];
    expect(attentionCounts(rows, fleet, NOW)).toEqual({ criticalVehicles: 1, warnVehicles: 1, badge: 3, anyCritical: true });
    expect(attentionCounts(rows.filter((r) => r.severity === 'info' || r.vehicle_id === 'gone'), fleet, NOW))
      .toEqual({ criticalVehicles: 0, warnVehicles: 0, badge: 0, anyCritical: false });
    // A snooze that has run out counts again.
    expect(attentionCounts([row({ vehicle_id: 'v2', severity: 'warn', snoozed_until: NOW - 1 })], fleet, NOW).badge).toBe(1);
  });
});
