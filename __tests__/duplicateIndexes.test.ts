/// <reference types="node" />
/**
 * The indexes that duplicated a primary key are gone, and every query that
 * used them is still a SEARCH on the primary key, not a SCAN.
 *
 * ⚠️ WHY A MIGRATION AND NOT A DELETED LINE. idx_samples_time, idx_ocv_time,
 * idx_estimator_state_device, idx_location_points_device and
 * idx_link_events_device were each equal to (or, for link_events, a strict
 * prefix of) their table's PRIMARY KEY, so SQLite maintained a second b-tree
 * identical to the first on every insert - 25-35 % extra on a 12k-sample bulk
 * insert, measured. The CREATE INDEX IF NOT EXISTS statements live in
 * migrations that have already run on every phone, so removing them from the
 * source would change nothing there; only a DROP in a NEW entry does.
 *
 * ⚠️ AND THE PLAN IS PINNED, because "the PK serves the same query" is the
 * claim that justifies the drop. A composite PK autoindex is a b-tree the
 * planner can walk in either direction, so ORDER BY epoch_s DESC needs no
 * separate DESC index. If a future query were to fall off the PK onto a full
 * scan, this is where it shows.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

type Repo = typeof import('../src/db');

function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

const DROPPED: Array<[table: string, index: string]> = [
  ['samples', 'idx_samples_time'],
  ['ocv_readings', 'idx_ocv_time'],
  ['estimator_state', 'idx_estimator_state_device'],
  ['location_points', 'idx_location_points_device'],
  ['link_events', 'idx_link_events_device'],
];

describe('the duplicate indexes are dropped on an upgraded database', () => {
  test.each(DROPPED)('%s no longer carries %s', async (table, index) => {
    const d = await fresh().db();
    const names = (await d.getAllAsync<{ name: string }>(`PRAGMA index_list(${table})`)).map((r) => r.name);
    expect(names).not.toContain(index);
    // The PK autoindex is still there; that is what serves the queries now.
    expect(names.some((n) => n.startsWith('sqlite_autoindex_'))).toBe(true);
  });

  test('the indexes that are NOT duplicates survive', async () => {
    // idx_cranks_battery is keyed on battery_id, which the PK (device_id, seq)
    // cannot serve; a drop list that caught it would be a regression, not a
    // cleanup.
    const d = await fresh().db();
    const names = (await d.getAllAsync<{ name: string }>('PRAGMA index_list(crank_events)')).map((r) => r.name);
    expect(names).toContain('idx_cranks_battery');
    expect(names).toContain('idx_cranks_time');
  });
});

/** The query plan's detail lines, which say SEARCH ... USING ... or SCAN. */
async function plan(d: Awaited<ReturnType<Repo['db']>>, sql: string, params: unknown[]): Promise<string[]> {
  const rows = await d.getAllAsync<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params as any);
  return rows.map((r) => r.detail);
}

describe('every query the dropped indexes served is still a primary-key SEARCH', () => {
  // The exact SQL the repository runs, so a reworded query is re-pinned here.
  const QUERIES: Array<[name: string, table: string, sql: string, params: unknown[]]> = [
    ['listSamples', 'samples',
      'SELECT epoch_s,volts,amps,temp_c,soc FROM samples WHERE device_id = ? AND epoch_s BETWEEN ? AND ? ORDER BY epoch_s ASC',
      ['d', 0, 10]],
    ['countSamples (B4.4 park-row cache)', 'samples',
      'SELECT COUNT(*) n FROM samples WHERE device_id = ? AND epoch_s BETWEEN ? AND ?',
      ['d', 0, 10]],
    ['listSamples newest-first (latestSample)', 'samples',
      'SELECT epoch_s,volts,amps,temp_c,soc FROM samples WHERE device_id = ? AND epoch_s BETWEEN ? AND ? ORDER BY epoch_s DESC LIMIT 1',
      ['d', 0, 10]],
    ['listLocations', 'location_points',
      'SELECT * FROM location_points WHERE device_id = ? AND epoch_s BETWEEN ? AND ? ORDER BY epoch_s ASC',
      ['d', 0, 10]],
    ['listLinkEvents', 'link_events',
      'SELECT epoch_s,event,reason FROM link_events WHERE device_id = ? AND epoch_s BETWEEN ? AND ? ORDER BY epoch_s ASC',
      ['d', 0, 10]],
    ['listOcv (DESC through the PK)', 'ocv_readings',
      'SELECT * FROM ocv_readings WHERE device_id = ? AND epoch_s >= ? ORDER BY epoch_s DESC LIMIT ?',
      ['d', 0, 10]],
    ['latestEstimatorState (DESC through the PK)', 'estimator_state',
      'SELECT * FROM estimator_state WHERE device_id = ? ORDER BY read_at DESC LIMIT 1',
      ['d']],
  ];

  test.each(QUERIES)('%s', async (_name, table, sql, params) => {
    const d = await fresh().db();
    const details = await plan(d, sql, params);
    const forTable = details.filter((s) => s.includes(table));
    expect(forTable.length).toBeGreaterThan(0);
    for (const s of forTable) {
      expect(s).toMatch(/^SEARCH /);
      expect(s).toMatch(new RegExp(`USING (?:COVERING )?INDEX sqlite_autoindex_${table}_1|USING PRIMARY KEY`));
    }
    // And no sort step: the PK order IS the requested order, forwards or back.
    expect(details.some((s) => /TEMP B-TREE/.test(s))).toBe(false);
  });
});
