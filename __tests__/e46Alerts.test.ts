/// <reference types="node" />
/**
 * OPEN_WORK E46 (E): alerts.
 *
 * - resolveMissingAlerts closes only kinds this build evaluates. On 2026-11-24..26 a JS 80 phone closed JS 81's
 *   agm_undercharge (a kind it had never heard of) on every pass, the JS 81 phone raised it again, and the two phones
 *   raised and resolved each other's alerts 34 times.
 * - The store-level selectors the UI uses: open alerts for ACTIVE vehicles only, one per vehicle and kind (the most
 *   severe stands for it, the newest breaks a tie), sorted by severity; and the warn + critical counts for the home banner and the tab badge - which counted
 *   archived vehicles' alerts for good and read "0 things to watch" with only an info row open.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { EVALUATED_ALERT_KINDS } from '../src/domain/alertKinds';
import { alertCounts, attentionBannerText, selectOpenAlerts } from '../src/domain/openAlerts';
import type { AlertRow } from '../src/db';

type Repo = typeof import('../src/db');
function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

describe('resolveMissingAlerts closes only kinds this build evaluates', () => {
  test('a kind added by a newer build stays open; an evaluated kind that stopped firing closes', async () => {
    const DB = fresh();
    const v = await DB.createVehicle({ name: 'Corolla' });
    const base = { vehicle_id: v, device_id: '1c8f5733ce4a', severity: 'info' as const, title: 't', body: null };
    await DB.raiseAlert({ ...base, kind: 'battery_age' });
    await DB.raiseAlert({ ...base, kind: 'some_kind_from_build_90' });
    await DB.raiseAlert({ ...base, kind: 'soh_watch', severity: 'warn' });
    // This pass evaluated every kind it knows; only soh_watch still fires.
    const closed = await DB.resolveMissingAlerts(v, ['soh_watch']);
    expect(closed).toBe(1);
    expect((await DB.listOpenAlertKinds(v)).sort()).toEqual(['soh_watch', 'some_kind_from_build_90']);
  });

  test('a pass that does not evaluate agm_undercharge (as JS 80 did not) leaves it open', async () => {
    const DB = fresh();
    const v = await DB.createVehicle({ name: 'Corolla' });
    await DB.raiseAlert({ vehicle_id: v, device_id: null, kind: 'agm_undercharge', severity: 'info', title: 't', body: null });
    // A pass evaluating every kind JS 80 knew - not agm_undercharge. JS 80 itself closed it; this rule is why a later
    // build that drops or does not know a kind can no longer do the same.
    const js80Kinds = EVALUATED_ALERT_KINDS.filter((k) => k !== 'agm_undercharge');
    expect(await DB.resolveMissingAlerts(v, [], js80Kinds)).toBe(0);
    expect(await DB.listOpenAlertKinds(v)).toEqual(['agm_undercharge']);
  });

  test('every AlertKind is evaluated (the list is checked against the union at compile time), and nothing else', () => {
    expect([...EVALUATED_ALERT_KINDS].sort()).toEqual([
      'agm_undercharge', 'alternator_fault', 'alternator_high', 'alternator_low', 'battery_age', 'crank_weak',
      'device_silent', 'device_unstable', 'no_start', 'parasitic_drain', 'rin_jump', 'sensor_fault', 'soc_critical',
      'soc_low', 'soh_replace', 'soh_watch', 'temp_sensor_fault', 'temperature_extreme',
    ]);
  });
});

describe('the alert selectors', () => {
  const row = (over: Partial<AlertRow>): AlertRow => ({
    id: Math.random().toString(36).slice(2), vehicle_id: 'v1', device_id: null, kind: 'soh_watch', severity: 'warn',
    title: 't', body: null, created_at: 1000, acknowledged_at: null, snoozed_until: null, notified_at: null, resolved_at: null,
    ...over,
  });
  const fleet = [
    { vehicle: { id: 'v1', archived_at: null } },
    { vehicle: { id: 'v2', archived_at: null } },
    // An archived vehicle that is still in a list somewhere (the cached fleet, say): its alerts are not shown.
    { vehicle: { id: 'v3', archived_at: 1_793_809_063 } },
  ];

  test('active vehicles only, one per vehicle and kind (equal severity: newest wins), critical first then newest', () => {
    const alerts = [
      row({ id: 'a', vehicle_id: 'v1', kind: 'soh_watch', created_at: 1000 }),
      row({ id: 'b', vehicle_id: 'v1', kind: 'soh_watch', created_at: 2000 }),          // the same condition from another phone
      row({ id: 'c', vehicle_id: 'v2', kind: 'agm_undercharge', severity: 'info', created_at: 3000 }),
      row({ id: 'd', vehicle_id: 'v2', kind: 'alternator_fault', severity: 'critical', created_at: 500 }),
      row({ id: 'e', vehicle_id: 'v3', kind: 'soh_replace', severity: 'critical', created_at: 4000 }),   // archived
      row({ id: 'f', vehicle_id: 'gone', kind: 'soh_replace', severity: 'critical', created_at: 4000 }), // deleted
      row({ id: 'g', vehicle_id: null, kind: 'device_silent', created_at: 4000 }),
      row({ id: 'h', vehicle_id: 'v1', kind: 'crank_weak', acknowledged_at: 5000 }),
    ];
    expect(selectOpenAlerts(alerts, fleet).map((a) => a.id)).toEqual(['d', 'b', 'c']);
  });

  test('the counts are warn + critical; an info alert alone shows no banner (it read "0 things to watch")', () => {
    const infoOnly = selectOpenAlerts([row({ severity: 'info', kind: 'battery_age' })], fleet);
    expect(alertCounts(infoOnly)).toEqual({ critical: 0, warn: 0, info: 1, attention: 0 });
    expect(attentionBannerText(alertCounts(infoOnly))).toBeNull();

    const archivedOnly = selectOpenAlerts([row({ vehicle_id: 'v3', severity: 'critical' })], fleet);
    expect(alertCounts(archivedOnly).attention).toBe(0);

    const mixed = selectOpenAlerts([
      row({ kind: 'soh_watch' }), row({ kind: 'soh_watch', created_at: 5 }), row({ vehicle_id: 'v2', kind: 'crank_weak' }),
    ], fleet);
    expect(alertCounts(mixed)).toEqual({ critical: 0, warn: 2, info: 0, attention: 2 });
    expect(attentionBannerText(alertCounts(mixed))).toBe('2 things to watch');
    expect(attentionBannerText({ critical: 1, warn: 3, info: 0, attention: 4 })).toBe('1 needs attention now');
    expect(attentionBannerText({ critical: 0, warn: 1, info: 0, attention: 1 })).toBe('1 thing to watch');
  });

  test('the most severe row of a vehicle and kind stands for it: an older critical beside a newer warn is a critical', () => {
    // Two phones raised parasitic_drain before syncing (pulled alerts are upserted by id, so both rows stay open), one
    // as critical and, a minute later, one as warn. Newest-wins counted it as "1 thing to watch".
    const open = selectOpenAlerts([
      row({ id: 'crit', kind: 'parasitic_drain', severity: 'critical', created_at: 1000 }),
      row({ id: 'warn', kind: 'parasitic_drain', severity: 'warn', created_at: 1060 }),
    ], fleet);
    expect(open.map((a) => a.id)).toEqual(['crit']);
    expect(alertCounts(open).critical).toBe(1);
    expect(attentionBannerText(alertCounts(open))).toBe('1 needs attention now');
    // A tie on severity is still broken by the newest.
    expect(selectOpenAlerts([
      row({ id: 'w1', kind: 'parasitic_drain', severity: 'warn', created_at: 1000 }),
      row({ id: 'w2', kind: 'parasitic_drain', severity: 'warn', created_at: 1060 }),
    ], fleet).map((a) => a.id)).toEqual(['w2']);
  });

  test('keepUnassigned (the Alerts tab): an alert with no vehicle is listed; an archived vehicle\'s still is not', () => {
    const rows = [
      row({ id: 'g', vehicle_id: null, kind: 'device_silent' }),
      row({ id: 'e', vehicle_id: 'v3', kind: 'soh_replace', severity: 'critical' }),
    ];
    expect(selectOpenAlerts(rows, fleet, { keepUnassigned: true }).map((a) => a.id)).toEqual(['g']);
    expect(selectOpenAlerts(rows, fleet).map((a) => a.id)).toEqual([]);
  });
});
