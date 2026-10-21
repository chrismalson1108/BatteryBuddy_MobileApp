/**
 * The alert lifecycle, run against a real SQLite with the real migrations and
 * the real queries.
 *
 * ⚠️ THIS IS THE TEST THAT WOULD HAVE CAUGHT IT. Chris accumulated 49
 * identical "weak start" alerts on one vehicle, one every two minutes, and
 * acknowledging them did nothing. The cause was two predicates about the same
 * fact written a hundred lines apart as inverses of each other — the dedupe
 * asked `snoozed_until > now`, the inbox asked `<= now` — meeting a value
 * neither author considered. Nothing about either query looks wrong alone, and
 * no amount of reading them catches it; running them both against the same row
 * does, immediately.
 */
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/db/schema';
import {
  SQL_LIST_OPEN, SQL_FIND_LIVE, SQL_UPSERT_CLOUD, SQL_LIST_OPEN_KINDS, sqlResolveMissing,
} from '../src/db/alertSql';
import {
  evaluateAlerts, kindsToKeepOpen, updateFirstSeen, sustainObservations,
  updateAmpsTracker, trackerMeanA, SUSTAIN_ALTERNATOR_LOW_S,
  type AlertContext, type AlertKind, type AmpsTracker,
} from '../src/domain/alerts';
import type { Telemetry } from '../src/device/contract';

const NOW = 1_790_000_000;
const VEH = 'd8687fe6-c949-44f5-91b7-e93d7607398c';

/** alerts.vehicle_id has a foreign key, so the parents have to exist. */
function seedVehicles(db: DatabaseSync) {
  for (const id of [VEH, 'other', 'other-vehicle']) {
    db.prepare('INSERT INTO vehicles (id,name,created_at,updated_at) VALUES (?,?,?,?)')
      .run(id, id, NOW, NOW);
  }
}

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const m of MIGRATIONS) db.exec(m);
  seedVehicles(db);
  return db;
}

/** Mirrors raiseAlert: look for a live one, insert only if there is none. */
function raise(db: DatabaseSync, id: string, kind: string, vehicle: string | null = VEH, at = NOW) {
  const live = db.prepare(SQL_FIND_LIVE).get(vehicle, kind);
  if (live) return null;
  db.prepare(
    'INSERT INTO alerts (id,vehicle_id,device_id,kind,severity,title,body,created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, vehicle, 'dev', kind, 'warn', 'weak start', 'body', at);
  return id;
}

const openCount = (db: DatabaseSync) => (db.prepare(SQL_LIST_OPEN).all(NOW) as unknown[]).length;
const rowCount = (db: DatabaseSync) => (db.prepare('SELECT count(*) c FROM alerts').get() as any).c;

describe('the migrations apply and the schema is what the queries expect', () => {
  test('every migration runs on a fresh database', () => {
    expect(() => freshDb()).not.toThrow();
  });

  test('alerts has resolved_at', () => {
    const cols = (freshDb().prepare("PRAGMA table_info(alerts)").all() as any[]).map((c) => c.name);
    expect(cols).toContain('resolved_at');
  });
});

describe('one alert per ongoing condition', () => {
  test('a condition that keeps firing does not keep producing alerts', () => {
    const db = freshDb();
    // The real cadence: a sync every two minutes, for two hours.
    for (let i = 0; i < 60; i++) raise(db, `a${i}`, 'crank_weak', VEH, NOW + i * 120);
    expect(rowCount(db)).toBe(1);
    expect(openCount(db)).toBe(1);
  });

  test('different kinds and different vehicles are not merged', () => {
    const db = freshDb();
    raise(db, 'a', 'crank_weak');
    raise(db, 'b', 'soc_low');
    raise(db, 'c', 'crank_weak', 'other-vehicle');
    raise(db, 'd', 'sensor_fault', null);          // a vehicle-less alert
    expect(openCount(db)).toBe(4);
    // and each is still deduped on its own terms
    raise(db, 'e', 'crank_weak');
    raise(db, 'f', 'sensor_fault', null);
    expect(openCount(db)).toBe(4);
  });
});

describe('"Got it" means it', () => {
  test('acknowledging a condition that is still true does not re-arm it', () => {
    // THE HEADLINE BUG. The old dedupe required acknowledged_at IS NULL, so
    // dismissing an ongoing problem raised a fresh alert on the next pass.
    const db = freshDb();
    raise(db, 'a', 'crank_weak');
    db.prepare('UPDATE alerts SET acknowledged_at = ? WHERE id = ?').run(NOW, 'a');
    for (let i = 0; i < 30; i++) raise(db, `b${i}`, 'crank_weak', VEH, NOW + i * 120);
    expect(rowCount(db)).toBe(1);
    expect(openCount(db)).toBe(0);
  });

  test('it comes back only if the condition actually cleared first', () => {
    const db = freshDb();
    raise(db, 'a', 'crank_weak');
    db.prepare('UPDATE alerts SET acknowledged_at = ? WHERE id = ?').run(NOW, 'a');

    // A pass where crank_weak no longer fires: soc_low did instead.
    db.prepare(sqlResolveMissing(1)).run(NOW + 600, VEH, 'soc_low');

    raise(db, 'b', 'crank_weak', VEH, NOW + 900);
    expect(rowCount(db)).toBe(2);
    expect(openCount(db)).toBe(1);          // the new one, unacknowledged
  });

  test('a condition that clears leaves the inbox by itself', () => {
    // Charge the battery and the low-charge warning should go, not sit there
    // waiting to be dismissed by hand.
    const db = freshDb();
    raise(db, 'a', 'soc_low');
    expect(openCount(db)).toBe(1);
    db.prepare(sqlResolveMissing(0)).run(NOW + 600, VEH);
    expect(openCount(db)).toBe(0);
    expect(rowCount(db)).toBe(1);           // resolved, never deleted
  });

  test('resolving is scoped to one vehicle', () => {
    const db = freshDb();
    raise(db, 'a', 'crank_weak', VEH);
    raise(db, 'b', 'crank_weak', 'other');
    db.prepare(sqlResolveMissing(0)).run(NOW + 600, VEH);
    expect(openCount(db)).toBe(1);
  });
});

describe('the mirror must not corrupt a null snooze', () => {
  test('a round trip through upsertCloudAlert leaves snoozed_until NULL', () => {
    // MAX(COALESCE(a,0), COALESCE(b,0)) is 0 for two NULLs, and 0 is a real
    // timestamp to every predicate. This is the single write that produced 49
    // alerts.
    const db = freshDb();
    raise(db, 'a', 'crank_weak');
    const row: any = db.prepare('SELECT * FROM alerts WHERE id = ?').get('a');
    db.prepare(SQL_UPSERT_CLOUD).run(row.id, row.vehicle_id, row.device_id, row.kind,
      row.severity, row.title, row.body, row.created_at, null, null, null, null);
    const after: any = db.prepare('SELECT snoozed_until FROM alerts WHERE id = ?').get('a');
    expect(after.snoozed_until).toBeNull();
  });

  test('and the dedupe still sees it after that round trip', () => {
    // The actual failure: invisible to the dedupe, visible in the inbox.
    const db = freshDb();
    raise(db, 'a', 'crank_weak');
    const row: any = db.prepare('SELECT * FROM alerts WHERE id = ?').get('a');
    db.prepare(SQL_UPSERT_CLOUD).run(row.id, row.vehicle_id, row.device_id, row.kind,
      row.severity, row.title, row.body, row.created_at, null, null, null, null);
    expect(raise(db, 'b', 'crank_weak')).toBeNull();
    expect(rowCount(db)).toBe(1);
  });

  test('an alert is never both hidden from the dedupe and shown to the user', () => {
    // The invariant the two predicates violated. Checked across every value of
    // snoozed_until that could plausibly be stored, including the 0 that broke
    // it and the negative a clock skew could produce.
    for (const snooze of [null, 0, -1, 1, NOW - 1, NOW, NOW + 1, NOW + 86400]) {
      const db = freshDb();
      raise(db, 'a', 'crank_weak');
      db.prepare('UPDATE alerts SET snoozed_until = ? WHERE id = ?').run(snooze, 'a');
      const shown = openCount(db) > 0;
      const deduped = raise(db, 'b', 'crank_weak') === null;
      // If it is shown to the user it MUST block a duplicate. (The reverse is
      // fine: a snoozed alert is hidden and still blocks one.)
      expect(!shown || deduped).toBe(true);
    }
  });

  test('a real snooze still survives the round trip', () => {
    const db = freshDb();
    raise(db, 'a', 'crank_weak');
    const row: any = db.prepare('SELECT * FROM alerts WHERE id = ?').get('a');
    db.prepare(SQL_UPSERT_CLOUD).run(row.id, row.vehicle_id, row.device_id, row.kind,
      row.severity, row.title, row.body, row.created_at, null, NOW + 86400, null, null);
    const after: any = db.prepare('SELECT snoozed_until FROM alerts WHERE id = ?').get('a');
    expect(after.snoozed_until).toBe(NOW + 86400);
    expect(openCount(db)).toBe(0);          // hidden while snoozed
  });

  test('the local collapse survives the next pull', () => {
    // ⚠️ THE MIRROR IS NOT COLLAPSED SERVER-SIDE, DELIBERATELY - doing it in
    // both places risks the two sides choosing different survivors and then
    // fighting over resolved_at on every sync. So the phone resolves 48 of 49
    // rows and then immediately pulls those same rows back with resolved_at
    // NULL. If that un-resolved them the duplicates would all return.
    const db = freshDb();
    raise(db, 'a', 'crank_weak');
    db.prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(NOW + 60, 'a');
    const row: any = db.prepare('SELECT * FROM alerts WHERE id = ?').get('a');
    db.prepare(SQL_UPSERT_CLOUD).run(row.id, row.vehicle_id, row.device_id, row.kind,
      row.severity, row.title, row.body, row.created_at, null, null, null, null);
    const after: any = db.prepare('SELECT resolved_at FROM alerts WHERE id = ?').get('a');
    expect(after.resolved_at).toBe(NOW + 60);
  });

  test('a dismissal is never resurrected by the mirror', () => {
    const db = freshDb();
    raise(db, 'a', 'crank_weak');
    db.prepare('UPDATE alerts SET acknowledged_at = ? WHERE id = ?').run(NOW, 'a');
    const row: any = db.prepare('SELECT * FROM alerts WHERE id = ?').get('a');
    db.prepare(SQL_UPSERT_CLOUD).run(row.id, row.vehicle_id, row.device_id, row.kind,
      row.severity, row.title, row.body, row.created_at, null, null, null, null);
    const after: any = db.prepare('SELECT acknowledged_at FROM alerts WHERE id = ?').get('a');
    expect(after.acknowledged_at).toBe(NOW);
  });
});

describe('the v7 repair, against the shape of the real damage', () => {
  /** 49 crank_weak rows for one vehicle, snoozed_until=0, 8 acknowledged. */
  function damaged(): DatabaseSync {
    const db = new DatabaseSync(':memory:');
    for (const m of MIGRATIONS.slice(0, 6)) db.exec(m);   // pre-v7 schema
    seedVehicles(db);
    for (let i = 0; i < 49; i++) {
      db.prepare(
        'INSERT INTO alerts (id,vehicle_id,device_id,kind,severity,title,body,created_at,acknowledged_at,snoozed_until) VALUES (?,?,?,?,?,?,?,?,?,?)',
      ).run(`d${i}`, VEH, '441d645096ae', 'crank_weak', 'warn', 'Toyota grandpa car: weak start',
            'Voltage dipped to 6.97 V', NOW + i * 120, i < 8 ? NOW + i * 120 : null, 0);
    }
    db.exec(MIGRATIONS[6]);
    return db;
  }

  test('collapses to one row per condition without deleting anything', () => {
    const db = damaged();
    expect(rowCount(db)).toBe(49);
    const unresolved = (db.prepare('SELECT count(*) c FROM alerts WHERE resolved_at IS NULL').get() as any).c;
    expect(unresolved).toBe(1);
  });

  test('keeps the OLDEST row — when the condition was first seen', () => {
    const db = damaged();
    const kept: any = db.prepare('SELECT id, created_at FROM alerts WHERE resolved_at IS NULL').get();
    expect(kept.created_at).toBe(NOW);
  });

  test('inherits the acknowledgement — dismissing one of 49 meant all of them', () => {
    const db = damaged();
    const kept: any = db.prepare('SELECT acknowledged_at FROM alerts WHERE resolved_at IS NULL').get();
    expect(kept.acknowledged_at).not.toBeNull();
    expect(openCount(db)).toBe(0);
  });

  test('repairs snoozed_until = 0 back to NULL', () => {
    const db = damaged();
    const zeros = (db.prepare('SELECT count(*) c FROM alerts WHERE snoozed_until = 0').get() as any).c;
    expect(zeros).toBe(0);
  });

  test('and no new alert is raised afterwards while the condition persists', () => {
    const db = damaged();
    for (let i = 0; i < 20; i++) raise(db, `n${i}`, 'crank_weak', VEH, NOW + 100000 + i * 120);
    expect(rowCount(db)).toBe(49);
  });
});

/**
 * ⚠️ THE FLAP, REPLAYED THROUGH THE REAL QUERIES. Lukesmobile's alternator sat
 * around 13.5 V at hot idle and drifted across the 13.6 V raise point with
 * load; the database holds five alternator_low rows at 13.52, 13.43, 13.55,
 * 13.52 and 13.44 V. Each time a pass read 13.62 V the candidate vanished and
 * resolveMissingAlerts closed it, so the next dip raised a fresh one.
 *
 * This mirrors runAlertPass: evaluate, raise each candidate through the
 * dedupe, then resolve everything that is neither a candidate nor held open by
 * kindsToKeepOpen. Passes are 120 s apart, the app's sync cadence.
 */
describe('alternator_low at the raise threshold does not flap', () => {
  const RUNNING = 0x01 | 0x04;
  // ⚠️ R3/R4 (2026-10-06): tempC 25 (no temperature compensation in play,
  // see alternatorLowFloorV - this describe block is about the generic
  // raise/clear hysteresis, not R4's compensation itself, which has its own
  // describe block below) and amps 0.1 (not gaining charge, under
  // ALTERNATOR_LOW_NOT_CHARGING_A) - the current-gate R4 added, satisfied
  // throughout so these tests still exercise only the sustain/hysteresis
  // behaviour they are named for.
  const frame = (volts: number, flags = RUNNING): Telemetry => ({
    uptimeMs: 0, volts, amps: 0.1, tempC: 25, soc: null, soh: null,
    netAh: 0, crankCount: 0, flags, receivedAt: 0,
  });

  /** One runAlertPass for one vehicle. Returns the new firstSeen/amps state. */
  function pass(
    db: DatabaseSync, t: Telemetry, at: number,
    firstSeen: Partial<Record<AlertKind, number>>, amps: AmpsTracker | undefined, i: number,
  ) {
    const base: AlertContext = {
      vehicleName: 'Lukesmobile', telemetry: t, socState: null, soh: null,
      recentCranks: [], installedAt: null, lastSeenAt: null, now: at, zeroed: true,
    };
    const observed = sustainObservations(base);
    const fs = updateFirstSeen(firstSeen, observed, at);
    const altLowAmps = updateAmpsTracker(amps, observed.includes('alternator_low'), t.amps);
    const ctx: AlertContext = { ...base, firstSeen: fs, altLowMeanAmps: trackerMeanA(altLowAmps) };
    const candidates = evaluateAlerts(ctx);
    for (const c of candidates) raise(db, `p${i}-${c.kind}`, c.kind, VEH, at);
    const open = (db.prepare(SQL_LIST_OPEN_KINDS).all(VEH) as { kind: string }[]).map((r) => r.kind);
    const keep = [...candidates.map((c) => c.kind), ...kindsToKeepOpen(open, candidates, ctx)];
    db.prepare(sqlResolveMissing(keep.length)).run(at, VEH, ...keep);
    return { fs, altLowAmps };
  }

  const altRows = (db: DatabaseSync) =>
    (db.prepare("SELECT count(*) c FROM alerts WHERE kind = 'alternator_low'").get() as any).c;
  const altOpen = (db: DatabaseSync) =>
    (db.prepare("SELECT count(*) c FROM alerts WHERE kind = 'alternator_low' AND resolved_at IS NULL").get() as any).c;

  // ⚠️ R4 STRETCHED THE SUSTAIN FROM 60 s TO SUSTAIN_ALTERNATOR_LOW_S (10 min),
  // so a dip has to be held continuously that long before it raises - "two
  // passes" no longer reaches it. HOLD_PASSES * 120 s clears it with margin.
  const HOLD_PASSES = Math.ceil(SUSTAIN_ALTERNATOR_LOW_S / 120) + 1;

  test('the recorded readings interleaved with 13.62 V produce exactly one alert', () => {
    const db = freshDb();
    let fs: Partial<Record<AlertKind, number>> = {};
    let amps: AmpsTracker | undefined;
    let i = 0;
    // Each dip is held long enough to be sustained, then one pass reads
    // 13.62 V: above the raise point, below the clear - which also resets
    // the sustain clock, so each cycle below re-earns its own raise.
    for (const v of [13.52, 13.43, 13.55, 13.52, 13.44]) {
      const volts = [...Array(HOLD_PASSES).fill(v), 13.62];
      for (const x of volts) ({ fs, altLowAmps: amps } = pass(db, frame(x), NOW + 120 * i, fs, amps, i++));
    }
    expect(altRows(db)).toBe(1);             // before: five
    expect(altOpen(db)).toBe(1);
  });

  test('it still resolves at 13.80 V, and when the engine stops', () => {
    for (const [last, flags] of [[13.80, RUNNING], [12.76, 0x02]] as const) {
      const db = freshDb();
      let fs: Partial<Record<AlertKind, number>> = {};
      let amps: AmpsTracker | undefined;
      let i = 0;
      const volts = [...Array(HOLD_PASSES).fill(13.5), 13.62];
      for (const x of volts) ({ fs, altLowAmps: amps } = pass(db, frame(x), NOW + 120 * i, fs, amps, i++));
      expect(altOpen(db)).toBe(1);
      pass(db, frame(last, flags), NOW + 120 * i, fs, amps, i++);
      expect(altOpen(db)).toBe(0);
    }
  });

  test('SQL_LIST_OPEN_KINDS lists each open kind once, for that vehicle only', () => {
    const db = freshDb();
    raise(db, 'a', 'alternator_low');
    raise(db, 'b', 'soc_low');
    db.prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(NOW, 'b');
    raise(db, 'c', 'soc_low');
    db.prepare('UPDATE alerts SET acknowledged_at = ? WHERE id = ?').run(NOW, 'c');
    raise(db, 'd', 'crank_weak', 'other');
    const kinds = (db.prepare(SQL_LIST_OPEN_KINDS).all(VEH) as { kind: string }[]).map((r) => r.kind).sort();
    // An acknowledged alert is still OPEN (unresolved) - the hysteresis decides
    // whether the condition cleared, not whether the user has seen it.
    expect(kinds).toEqual(['alternator_low', 'soc_low']);
  });
});

/**
 * B4.4 / SOH-10 against the real queries: the alert pass now raises
 * alertPassPlan's `raise` and resolves everything not in raise + keepOpen,
 * as store.ts runAlertPass does. One condition at two depths is never open
 * twice, and the deeper one is never lost.
 */
describe('B4.4: the pass plan over the real alert queries (synthetic health contexts)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { alertPassPlan } = require('../src/domain/alerts') as typeof import('../src/domain/alerts');
  const sohCtx = (soh: number, band: string, lo: number, hi: number): AlertContext => ({
    vehicleName: 'V', telemetry: null, socState: null, recentCranks: [], installedAt: null, lastSeenAt: null, now: NOW,
    soh: {
      soh, band, confidence: 0.9, precisionLo: lo, precisionHi: hi, estimatedCca: 400, caption: null, headlineSet: 'rested',
      q: { quantity: 'health_pct', value: soh * 100, lo: lo * 100 - 10, hi: hi * 100 + 10, tier: 'estimated', caps: [], terms: [], reason: '', unlocks: [] },
      legacy: { soh: null, band: 'unknown', confidence: 0, n: 0 },
    } as any,
  });
  function runPass(db: DatabaseSync, c: AlertContext, at: number, n: number): string[] {
    const open = (db.prepare(SQL_LIST_OPEN_KINDS).all(VEH) as { kind: string }[]).map((r) => r.kind);
    const plan = alertPassPlan(open, evaluateAlerts(c), c);
    plan.raise.forEach((x, i) => raise(db, `p${n}-${i}`, x.kind, VEH, at));
    const keep = [...plan.raise.map((x) => x.kind), ...plan.keepOpen];
    db.prepare(sqlResolveMissing(keep.length)).run(at, VEH, ...keep);
    return (db.prepare(SQL_LIST_OPEN_KINDS).all(VEH) as { kind: string }[]).map((r) => r.kind).sort();
  }
  test('watch, then threshold (watch resolves as superseded), then watch again (replace held, no second watch row)', () => {
    const db = freshDb();
    expect(runPass(db, sohCtx(0.72, 'watch', 0.7, 0.74), NOW, 1)).toEqual(['soh_watch']);
    expect(runPass(db, sohCtx(0.66, 'threshold', 0.64, 0.68), NOW + 60, 2)).toEqual(['soh_replace']);
    expect(runPass(db, sohCtx(0.66, 'watch', 0.652, 0.67), NOW + 120, 3)).toEqual(['soh_replace']);
    expect((db.prepare("SELECT count(*) c FROM alerts WHERE kind = 'soh_watch'").get() as any).c).toBe(1);
    // An unknown result (computeSoh's NaN, no qualifier) clears nothing: soh_replace stays.
    const unknown = { ...sohCtx(0.66, 'watch', 0.652, 0.67), soh: { ...sohCtx(0.66, 'watch', 0.652, 0.67).soh!, soh: Number.NaN, band: 'unknown', q: null, precisionLo: null } as any };
    expect(runPass(db, unknown, NOW + 180, 4)).toEqual(['soh_replace']);
    // Only a figure whose precision interval clears 85 % resolves it.
    expect(runPass(db, sohCtx(0.92, 'good', 0.88, 0.95), NOW + 240, 5)).toEqual([]);
  });
});
